"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toErrorMessage } from "@/lib/errors";
import { isSupabaseConfigured } from "@/lib/env";
import { signIn, signUp } from "@/services/auth-service";
import { useSessionStore } from "@/stores/session-store";

export function AuthForm({
  mode,
  nextPath = "/dashboard",
  initialError = null,
}: {
  mode: "login" | "register";
  nextPath?: string;
  initialError?: string | null;
}) {
  const router = useRouter();
  const setUser = useSessionStore((state) => state.setUser);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const configured = isSupabaseConfigured();
  const callbackError = initialError
    ? {
        auth_unavailable: "Authentication is not configured for this deployment.",
        invalid_auth_link: "This authentication link is incomplete. Request a new one.",
        auth_link_expired: "This authentication link has expired. Request a new one.",
      }[initialError] ?? "Authentication could not be completed. Please try again."
    : null;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    try {
      if (mode === "login") {
        const user = await signIn({ email, password });
        setUser(user);
        toast.success("Signed in.");
        router.replace(nextPath);
        router.refresh();
        return;
      }
      const result = await signUp({ displayName, email, password });
      if (result.user && !result.needsEmailConfirmation) {
        setUser(result.user);
      }
      toast.success(
        result.needsEmailConfirmation
          ? "Check your email to confirm the account. Local workspaces already work without signing in."
          : "Account created.",
      );
      router.replace(result.needsEmailConfirmation ? "/login" : nextPath);
      router.refresh();
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="w-full max-w-md border-border/80 bg-card/80 backdrop-blur">
      <CardHeader>
        <CardTitle>{mode === "login" ? "Sign in" : "Create account"}</CardTitle>
        <CardDescription>
          {configured
            ? "Supabase Auth. Passwords are never stored in workspace snapshots."
            : "Supabase is not configured. Copy .env.example to .env.local — this form will not invent a session."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {callbackError ? (
          <p role="alert" className="mb-4 rounded-lg border border-rose-300/15 bg-rose-300/[0.05] p-3 text-sm text-rose-100/80">
            {callbackError}
          </p>
        ) : null}
        <form className="space-y-4" onSubmit={(event) => void onSubmit(event)}>
          {mode === "register" ? (
            <div className="space-y-2">
              <Label htmlFor="name">Display name</Label>
              <Input id="name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required />
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={8}
              required
            />
          </div>
          <Button className="w-full" type="submit" disabled={submitting || !configured}>
            {submitting ? "Working…" : mode === "login" ? "Sign in" : "Register"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          {mode === "login" ? (
            <>
              No account?{" "}
              <Link className="text-primary hover:underline" href={`/register?next=${encodeURIComponent(nextPath)}`}>
                Register
              </Link>
            </>
          ) : (
            <>
              Already registered?{" "}
              <Link className="text-primary hover:underline" href="/login">
                Sign in
              </Link>
            </>
          )}
        </p>
        {mode === "login" ? (
          <p className="mt-3 text-center text-sm">
            <Link className="text-primary hover:underline" href="/forgot-password">
              Forgot password?
            </Link>
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
