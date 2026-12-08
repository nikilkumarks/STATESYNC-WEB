import { Suspense } from "react";
import type { Metadata } from "next";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { RecoveryList } from "@/components/recovery/recovery-list";
import { LoadingState } from "@/components/ui/loading";
import { requireProtectedPage } from "@/lib/supabase/auth";

export const metadata: Metadata = {
  title: "Recovery",
};

export default function RecoveryPage() {
  return (
    <Suspense fallback={<LoadingState label="Checking your session" />}>
      <ProtectedRecoveryPage />
    </Suspense>
  );
}

async function ProtectedRecoveryPage() {
  await requireProtectedPage("/recovery");
  return (
    <AppShell>
      <PageHeader
        title="Recovery center"
        description="Review saved snapshots, preview previous versions, and restore workspace state."
      />
      <RecoveryList />
    </AppShell>
  );
}
