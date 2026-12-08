import { Suspense } from "react";
import type { Metadata } from "next";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceEditor } from "@/components/workspace/workspace-editor";
import { LoadingState } from "@/components/ui/loading";
import { requireProtectedPage } from "@/lib/supabase/auth";

export const metadata: Metadata = {
  title: "Workspace",
};

export default async function WorkspacePage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  return (
    <Suspense fallback={<LoadingState label="Checking your session" />}>
      <ProtectedWorkspacePage params={params} />
    </Suspense>
  );
}

async function ProtectedWorkspacePage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  await requireProtectedPage(`/workspace/${workspaceId}`);
  return (
    <AppShell>
      <PageHeader
        title="Workspace editor"
        description="Edit and save workspace state to your account, or to this browser in demo mode."
      />
      <WorkspaceEditor workspaceId={workspaceId} />
    </AppShell>
  );
}
