import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth/auth-form";
import { LoadingState } from "@/components/ui/loading";

export const metadata: Metadata = {
  title: "Register",
};

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4">
      <Link href="/" className="mb-8 text-sm font-semibold text-primary">
        StateSync Web
      </Link>
      <Suspense fallback={<LoadingState label="Preparing registration" />}>
        <RegisterForm searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function RegisterForm({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const nextPath =
    typeof next === "string" && next.startsWith("/") && !next.startsWith("//")
      ? next
      : "/dashboard";
  return <AuthForm mode="register" nextPath={nextPath} />;
}
