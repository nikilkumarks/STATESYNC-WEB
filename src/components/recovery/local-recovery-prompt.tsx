"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Clock3, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { isSupabaseConfigured } from "@/lib/env";
import { toErrorMessage } from "@/lib/errors";
import { nowIso } from "@/lib/utils";
import { listLocalRecoveryCandidates, type LocalRecoveryCandidate } from "@/lib/recovery/local-recovery";
import { persistLocalWorkspace } from "@/services/local-workspace-persistence";
import {
  initializeLocalSession,
  markLocalSessionDismissed,
  markLocalSessionRecovered,
} from "@/services/local-session";
import { saveWorkspace } from "@/lib/persistence/workspace-repository";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { createStableId } from "@/lib/ids";
import { formatDateTime } from "@/lib/utils";
import {
  preparePendingActionsForRecovery,
  summarizeWorkspaceReconstruction,
} from "@/services/workflow-reconstruction";

export function LocalRecoveryPrompt() {
  const router = useRouter();
  const user = useSessionStore((state) => state.user);
  const hydrated = useSessionStore((state) => state.hydrated);
  const [candidates, setCandidates] = useState<LocalRecoveryCandidate[]>([]);
  const [busyWorkspaceId, setBusyWorkspaceId] = useState<string | null>(null);

  useEffect(() => {
    if (isSupabaseConfigured() && (!hydrated || !user)) {
      return;
    }
    let cancelled = false;
    void initializeLocalSession()
      .then(() => listLocalRecoveryCandidates(isSupabaseConfigured() ? user?.id ?? null : null))
      .then((rows) => {
        if (!cancelled) {
          setCandidates(rows);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          toast.error(toErrorMessage(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [hydrated, user]);

  async function restore(candidate: LocalRecoveryCandidate): Promise<void> {
    setBusyWorkspaceId(candidate.workspaceId);
    const timestamp = nowIso();
    const state = {
      ...candidate.state,
      pendingActions: preparePendingActionsForRecovery(candidate.state.pendingActions),
      stateVersion: Math.max(
        candidate.state.stateVersion,
        candidate.workspace.state.stateVersion,
      ) + 1,
      capturedAt: timestamp,
      lastModifiedAt: timestamp,
      lastOperationId: createStableId(),
      isDirty: true,
    };
    const recoveredWorkspace = {
      ...candidate.workspace,
      name: typeof state.formValues.workspace?.name === "string"
        ? state.formValues.workspace.name
        : candidate.workspace.name,
      description: typeof state.formValues.workspace?.description === "string"
        ? state.formValues.workspace.description
        : candidate.workspace.description,
      state,
      updatedAt: timestamp,
    };

    try {
      await persistLocalWorkspace(recoveredWorkspace, {
        expectedCurrentState: {
          stateVersion: candidate.workspace.state.stateVersion,
          lastOperationId: candidate.workspace.state.lastOperationId,
        },
      });
      await markLocalSessionRecovered(candidate.sessionId, candidate.workspaceId);
      useWorkspaceStore.getState().setActiveWorkspace(recoveredWorkspace);
      setCandidates((current) =>
        current.filter((item) => item.workspaceId !== candidate.workspaceId),
      );
      router.push(`/workspace/${candidate.workspaceId}`);
      if (isSupabaseConfigured()) {
        try {
          const cloudSaved = await saveWorkspace(recoveredWorkspace);
          useWorkspaceStore.getState().setActiveWorkspace(cloudSaved);
          toast.success("Workspace recovered locally and saved to your account.");
        } catch (error) {
          toast.error(`Workspace recovered on this device, but cloud saving failed: ${toErrorMessage(error)}`);
        }
      } else {
        toast.success("Workspace recovered on this device.", {
          description: `${summarizeWorkspaceReconstruction(recoveredWorkspace, state).restoredElements.length} state elements reconstructed.`,
        });
      }
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setBusyWorkspaceId(null);
    }
  }

  async function dismiss(candidate: LocalRecoveryCandidate): Promise<void> {
    setBusyWorkspaceId(candidate.workspaceId);
    try {
      await markLocalSessionDismissed(candidate.sessionId, candidate.workspaceId);
      setCandidates((current) =>
        current.filter((item) => item.workspaceId !== candidate.workspaceId),
      );
    } catch (error) {
      toast.error(toErrorMessage(error));
    } finally {
      setBusyWorkspaceId(null);
    }
  }

  const visibleCandidates = isSupabaseConfigured()
    ? candidates.filter((candidate) => candidate.workspace.ownerId === user?.id)
    : candidates;
  if (visibleCandidates.length === 0) {
    return null;
  }

  return (
    <aside className="fixed bottom-4 right-4 z-50 w-[min(26rem,calc(100vw-2rem))] space-y-3" aria-label="Interrupted workspace recovery">
      {visibleCandidates.slice(0, 3).map((candidate) => {
        const summary = summarizeWorkspaceReconstruction(candidate.workspace, candidate.state);
        return (
        <Card key={`${candidate.sessionId}:${candidate.workspaceId}`} className="border-cyan-300/20 bg-[#0b1626] shadow-2xl shadow-black/40">
          <CardContent className="space-y-3 p-4">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cyan-300/10 text-cyan-200">
                <RotateCcw className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-100">Unfinished work found</p>
                <p className="mt-1 truncate text-xs text-slate-300">{candidate.workspace.name}</p>
                <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-400">
                  {candidate.state.unsavedContent.document || "Workspace state and workflow progress are ready to review."}
                </p>
                <ul className="mt-2 space-y-1 text-[10px] leading-4 text-slate-500">
                  {summary.restoredElements.map((element) => (
                    <li key={element.id}><span className="text-slate-400">{element.label}:</span> {element.value}</li>
                  ))}
                </ul>
                <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-500">
                  <Clock3 className="h-3 w-3" /> Last saved {formatDateTime(candidate.lastActiveAt)}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void dismiss(candidate)}
                disabled={busyWorkspaceId === candidate.workspaceId}
              >
                <X /> Dismiss
              </Button>
              <Button
                size="sm"
                onClick={() => void restore(candidate)}
                disabled={busyWorkspaceId === candidate.workspaceId}
              >
                <Check /> {busyWorkspaceId === candidate.workspaceId ? "Restoring…" : "Review & restore"}
              </Button>
            </div>
          </CardContent>
        </Card>
        );
      })}
    </aside>
  );
}
