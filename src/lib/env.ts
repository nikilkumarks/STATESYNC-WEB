export interface PublicEnv {
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  appUrl: string;
}

function readPublic(value: string | undefined): string | null {
  if (!value || value.trim().length === 0) {
    return null;
  }
  return value.trim();
}

export function isLocalhostUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "0.0.0.0" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

export function resolveAppUrl(): string {
  const configured = readPublic(process.env.NEXT_PUBLIC_APP_URL);
  const browserOrigin =
    typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    window.location.origin !== "null"
      ? window.location.origin
      : null;

  if (configured) {
    if (browserOrigin && !isLocalhostUrl(browserOrigin) && isLocalhostUrl(configured)) {
      return browserOrigin;
    }
    return configured;
  }

  if (browserOrigin) {
    return browserOrigin;
  }

  const vercelProductionHost = readPublic(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (vercelProductionHost) {
    return vercelProductionHost.startsWith("http")
      ? vercelProductionHost
      : `https://${vercelProductionHost}`;
  }

  const vercelHost = readPublic(process.env.VERCEL_URL);
  if (vercelHost) {
    return vercelHost.startsWith("http") ? vercelHost : `https://${vercelHost}`;
  }

  return "http://localhost:3000";
}

export function getPublicEnv(): PublicEnv {
  return {
    supabaseUrl: readPublic(process.env.NEXT_PUBLIC_SUPABASE_URL),
    supabaseAnonKey: readPublic(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    appUrl: resolveAppUrl(),
  };
}

export function isSupabaseConfigured(): boolean {
  const env = getPublicEnv();
  return Boolean(env.supabaseUrl && env.supabaseAnonKey);
}

export function requireServerSupabaseEnv(): {
  supabaseUrl: string;
  supabaseAnonKey: string;
} {
  const env = getPublicEnv();
  if (!env.supabaseUrl || !env.supabaseAnonKey) {
    throw new Error(
      "Supabase public environment variables are not configured. Copy .env.example to .env.local.",
    );
  }
  return {
    supabaseUrl: env.supabaseUrl,
    supabaseAnonKey: env.supabaseAnonKey,
  };
}
