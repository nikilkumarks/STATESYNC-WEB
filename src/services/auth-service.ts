"use client";

import { AppError } from "@/lib/errors";
import { getPublicEnv, isSupabaseConfigured } from "@/lib/env";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { parseOrThrow } from "@/lib/validation/parse";
import {
  emailSchema,
  loginSchema,
  passwordSchema,
  registerSchema,
  type LoginInput,
  type RegisterInput,
} from "@/lib/validation/schemas";
import type { AppUser } from "@/types/user";

export function mapSupabaseUser(user: {
  id: string;
  email?: string;
  created_at: string;
  user_metadata?: Record<string, unknown>;
}): AppUser {
  const displayName =
    typeof user.user_metadata?.full_name === "string"
      ? user.user_metadata.full_name
      : typeof user.user_metadata?.display_name === "string"
        ? user.user_metadata.display_name
        : null;
  const avatarUrl =
    typeof user.user_metadata?.avatar_url === "string"
      ? user.user_metadata.avatar_url
      : null;
  return {
    id: user.id,
    email: user.email ?? null,
    displayName,
    avatarUrl,
    createdAt: user.created_at,
  };
}

export async function signIn(input: LoginInput): Promise<AppUser> {
  const parsed = parseOrThrow(loginSchema, input);
  if (!isSupabaseConfigured()) {
    throw new AppError(
      "CONFIGURATION",
      "Authentication is unavailable until Supabase environment variables are set.",
    );
  }
  const supabase = createSupabaseBrowserClient();
  const { data, error } = await supabase.auth.signInWithPassword(parsed);
  if (error || !data.user) {
    throw new AppError("AUTH", error?.message ?? "Sign-in failed.");
  }
  return mapSupabaseUser(data.user);
}

export async function signUp(input: RegisterInput): Promise<{ user: AppUser | null; needsEmailConfirmation: boolean }> {
  const parsed = parseOrThrow(registerSchema, input);
  if (!isSupabaseConfigured()) {
    throw new AppError(
      "CONFIGURATION",
      "Registration is unavailable until Supabase environment variables are set.",
    );
  }
  const supabase = createSupabaseBrowserClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.email,
    password: parsed.password,
    options: {
      data: {
        full_name: parsed.displayName,
        display_name: parsed.displayName,
      },
      emailRedirectTo: new URL("/auth/callback?next=%2Fdashboard", getPublicEnv().appUrl).toString(),
    },
  });
  if (error) {
    throw new AppError("AUTH", error.message);
  }
  return {
    user: data.user ? mapSupabaseUser(data.user) : null,
    needsEmailConfirmation: !data.session,
  };
}

export async function signOut(): Promise<void> {
  if (!isSupabaseConfigured()) {
    return;
  }
  const supabase = createSupabaseBrowserClient();
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new AppError("AUTH", error.message);
  }
}

export async function getCurrentUser(): Promise<AppUser | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }
  const supabase = createSupabaseBrowserClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    throw new AppError("AUTH", error.message);
  }
  if (!data.user) {
    return null;
  }
  return mapSupabaseUser(data.user);
}

export async function requestPasswordReset(email: string): Promise<void> {
  const parsedEmail = parseOrThrow(emailSchema, email);
  if (!isSupabaseConfigured()) {
    throw new AppError("CONFIGURATION", "Password reset requires Supabase configuration.");
  }
  const supabase = createSupabaseBrowserClient();
  const redirectTo = new URL("/auth/callback?next=%2Freset-password", getPublicEnv().appUrl).toString();
  const { error } = await supabase.auth.resetPasswordForEmail(parsedEmail, { redirectTo });
  if (error) {
    throw new AppError("AUTH", error.message);
  }
}

export async function updatePassword(password: string): Promise<void> {
  const parsedPassword = parseOrThrow(passwordSchema, password);
  if (!isSupabaseConfigured()) {
    throw new AppError("CONFIGURATION", "Password updates require Supabase configuration.");
  }
  const supabase = createSupabaseBrowserClient();
  const { error } = await supabase.auth.updateUser({ password: parsedPassword });
  if (error) {
    throw new AppError("AUTH", error.message);
  }
}
