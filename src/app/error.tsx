"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Route error boundary triggered:", error);
  }, [error]);

  const displayMessage =
    process.env.NODE_ENV === "production" && !error.digest
      ? "An unexpected error occurred while rendering this view. Your local workspace data remains intact in browser storage."
      : error.message || "An unexpected error occurred. Your local workspace data remains intact.";

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="max-w-md text-sm text-muted-foreground">{displayMessage}</p>
      {error.digest ? (
        <p className="font-mono text-xs text-slate-500">Reference ID: {error.digest}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button onClick={reset}>Try again</Button>
        <Button variant="outline" asChild>
          <Link href="/dashboard">Open dashboard</Link>
        </Button>
      </div>
    </div>
  );
}
