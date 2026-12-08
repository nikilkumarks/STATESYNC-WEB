"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Root error boundary triggered:", error);
  }, [error]);

  return (
    <html lang="en" className="dark">
      <body className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#070f1c] px-6 text-center font-sans text-[#e8eef8] antialiased">
        <h1 className="text-2xl font-semibold tracking-tight">StateSync encountered an unexpected error</h1>
        <p className="max-w-md text-sm text-[#8ea0b8]">
          Your locally saved workspace data remains stored in this browser. Try recovering the view or returning to the home page.
        </p>
        {error.digest ? (
          <p className="font-mono text-xs text-slate-500">Reference ID: {error.digest}</p>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-lg bg-[#3b82f6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563eb]"
          >
            Try again
          </button>
          <a
            href="/dashboard"
            className="rounded-lg border border-[#1b2b40] px-4 py-2 text-sm font-medium text-[#d7e3f5] hover:bg-[#132338]"
          >
            Open dashboard
          </a>
        </div>
      </body>
    </html>
  );
}
