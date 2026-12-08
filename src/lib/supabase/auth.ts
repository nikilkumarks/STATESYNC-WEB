import "server-only";

import { io } from "next/cache";
import { redirect } from "next/navigation";
import { AppError } from "@/lib/errors";
import { isSupabaseConfigured } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function requireAuthenticatedServerContext() {
  if (!isSupabaseConfigured()) {
    throw new AppError("CONFIGURATION", "Supabase is not configured.");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    throw new AppError("AUTH", "Could not verify the current session.", error);
  }
  if (!data.user) {
    throw new AppError("AUTH", "You must sign in to access this data.");
  }

  return { supabase, user: data.user };
}

export async function requireProtectedPage(returnTo: string): Promise<void> {
  if (!isSupabaseConfigured()) {
    return;
  }

  await io();

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    const safeReturnTo = returnTo.startsWith("/") && !returnTo.startsWith("//")
      ? returnTo
      : "/dashboard";
    redirect(`/login?next=${encodeURIComponent(safeReturnTo)}`);
  }
}
