"use client";

import { useEffect, useState } from "react";
import { getWorkspace } from "@/lib/persistence/workspace-repository";
import type { Workspace } from "@/types/workspace";

export function useWorkspace(workspaceId: string | null) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(Boolean(workspaceId));

  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    let cancelled = false;
    void getWorkspace(workspaceId).then((row) => {
      if (cancelled) {
        return;
      }
      setWorkspace(row ?? null);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  if (!workspaceId) {
    return { workspace: null, loading: false, setWorkspace };
  }

  return { workspace, loading, setWorkspace };
}
