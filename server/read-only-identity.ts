/** Server-owned scope for the owner-approved JLT Grok Portal login. */
export const READ_ONLY_PORTAL_EMAIL = "1t0pbsh3@mail.grokbot.com";

export function isReadOnlyPortalAccount(
  user: { email?: unknown } | null | undefined
): boolean {
  return (
    typeof user?.email === "string" &&
    user.email.trim().toLowerCase() === READ_ONLY_PORTAL_EMAIL
  );
}
