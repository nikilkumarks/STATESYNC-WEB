import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export function getSafeReturnPath(value: string | null, requestUrl: string): string {
  if (!value?.startsWith("/")) {
    return "/dashboard";
  }

  try {
    let decodedValue = value;
    while (decodedValue.includes("%")) {
      const nextValue = decodeURIComponent(decodedValue);
      if (nextValue === decodedValue) {
        break;
      }
      decodedValue = nextValue;
    }
    if (decodedValue.includes("\\") || decodedValue.startsWith("//")) {
      return "/dashboard";
    }

    const requestOrigin = new URL(requestUrl).origin;
    const destination = new URL(value, requestUrl);
    if (destination.origin !== requestOrigin) {
      return "/dashboard";
    }
    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return "/dashboard";
  }
}

export async function GET(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.redirect(new URL("/login?error=auth_unavailable", request.url));
  }

  const code = request.nextUrl.searchParams.get("code");
  if (!code) {
    return NextResponse.redirect(new URL("/login?error=invalid_auth_link", request.url));
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    return NextResponse.redirect(new URL("/login?error=auth_link_expired", request.url));
  }

  return NextResponse.redirect(
    new URL(getSafeReturnPath(request.nextUrl.searchParams.get("next"), request.url), request.url),
  );
}
