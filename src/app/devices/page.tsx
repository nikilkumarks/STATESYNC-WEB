import { Suspense } from "react";
import type { Metadata } from "next";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { DeviceList } from "@/components/devices/device-list";
import { LoadingState } from "@/components/ui/loading";
import { requireProtectedPage } from "@/lib/supabase/auth";

export const metadata: Metadata = {
  title: "Devices",
};

export default function DevicesPage() {
  return (
    <Suspense fallback={<LoadingState label="Checking your session" />}>
      <ProtectedDevicesPage />
    </Suspense>
  );
}

async function ProtectedDevicesPage() {
  await requireProtectedPage("/devices");
  return (
    <AppShell>
      <PageHeader
        title="Device management"
        description="Manage devices registered to your account or this local demo browser."
      />
      <DeviceList />
    </AppShell>
  );
}
