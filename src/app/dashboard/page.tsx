import { Suspense } from "react";
import type { Metadata } from "next";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceList } from "@/components/dashboard/workspace-list";
import { LoadingState } from "@/components/ui/loading";
import { requireProtectedPage } from "@/lib/supabase/auth";

export const metadata: Metadata = {
  title: "Dashboard",
};

export default function DashboardPage() {
  return (
    <Suspense fallback={<LoadingState label="Checking your session" />}>
      <ProtectedDashboardPage />
    </Suspense>
  );
}

async function ProtectedDashboardPage() {
  await requireProtectedPage("/dashboard");
  return (
    <AppShell>
      <PageHeader
        title="Workspaces"
        description="Resume operational work from your account or, in demo mode, this browser."
      />
      <WorkspaceList />
    </AppShell>
  );
}
