import "server-only";

/**
 * Service-role credentials stay on the server. Do not import this module
 * from Client Components or any file that re-exports into the browser bundle.
 */
export function getServiceRoleKey(): string | null {
  if (process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY must not be prefixed with NEXT_PUBLIC_.");
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key && key.length > 0 ? key : null;
}
