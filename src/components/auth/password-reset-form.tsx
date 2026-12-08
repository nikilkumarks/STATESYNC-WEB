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
import { requestPasswordReset, updatePassword } from "@/services/auth-service";

export function PasswordResetForm({ mode }: { mode: "request" | "update" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    try {
      if (mode === "request") {
        await requestPasswordReset(email);
        toast.success("If an account exists for that email, a reset link is on its way.");
        return;
      }
      if (password !== confirmPassword) {
        toast.error("Passwords do not match.");
        return;
      }
      await updatePassword(password);
      toast.success("Password updated. You can now sign in with the new password.");
      router.replace("/dashboard");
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
        <CardTitle>{mode === "request" ? "Reset your password" : "Choose a new password"}</CardTitle>
        <CardDescription>
          {mode === "request"
            ? "We’ll send a secure recovery link if the account is registered."
            : "Set a new password for your StateSync account."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={(event) => void onSubmit(event)}>
          {mode === "request" ? (
            <div className="space-y-2">
              <Label htmlFor="reset-email">Email</Label>
              <Input
                id="reset-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm password</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                />
              </div>
            </>
          )}
          <Button className="w-full" type="submit" disabled={submitting || !isSupabaseConfigured()}>
            {submitting ? "Working…" : mode === "request" ? "Send recovery link" : "Update password"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Return to{" "}
          <Link className="text-primary hover:underline" href="/login">
            sign in
          </Link>
        </p>
        {!isSupabaseConfigured() ? (
          <p className="mt-3 text-center text-xs text-muted-foreground">
            Password recovery is unavailable in local demo mode.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
