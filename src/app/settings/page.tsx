import { Suspense } from "react";
import type { Metadata } from "next";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { SettingsForm } from "@/components/settings/settings-form";
import { LoadingState } from "@/components/ui/loading";
import { requireProtectedPage } from "@/lib/supabase/auth";

export const metadata: Metadata = {
  title: "Settings",
};

export default function SettingsPage() {
  return (
    <Suspense fallback={<LoadingState label="Checking your session" />}>
      <ProtectedSettingsPage />
    </Suspense>
  );
}

async function ProtectedSettingsPage() {
  await requireProtectedPage("/settings");
  return (
    <AppShell>
      <PageHeader title="Settings" description="Manage your account, device and saving preferences." />
      <SettingsForm />
    </AppShell>
  );
}
