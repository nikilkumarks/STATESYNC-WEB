"use client";

import type { WorkspaceState } from "@/types/workspace";

export function WorkspaceStateInspector({ state }: { state: WorkspaceState }) {
  if (process.env.NODE_ENV !== "development") {
    return null;
  }

  return (
    <details className="overflow-hidden rounded-xl border border-emerald-300/15 bg-emerald-300/[0.025]">
      <summary className="cursor-pointer px-4 py-3 text-xs font-medium text-emerald-200">
        Live captured workspace state
      </summary>
      <pre className="max-h-[32rem] overflow-auto border-t border-emerald-300/10 p-4 text-[11px] leading-5 text-emerald-100/80">
        {JSON.stringify(state, null, 2)}
      </pre>
    </details>
  );
}
