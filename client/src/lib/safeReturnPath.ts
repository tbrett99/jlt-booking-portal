/** Only same-origin, absolute local paths may be used after sign-in. */
export function safeReturnPath(
  value: string | null | undefined,
  fallback = "/"
): string {
  if (!value || !value.startsWith("/") || value.startsWith("//"))
    return fallback;
  if (/[\\\u0000-\u0020\u007f]/.test(value)) return fallback;
  // Check encoded forms too: intermediaries may decode a path before redirecting.
  let decoded = value;
  for (let i = 0; i < 5; i += 1) {
    if (
      /[\\\u0000-\u001f\u007f]/.test(decoded) ||
      !decoded.startsWith("/") ||
      decoded.startsWith("//")
    )
      return fallback;
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) return value;
      decoded = next;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/** Keep the branch safe while the password API expands its success union. */
export function requiresMfa(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "success" in value &&
    value.success === false &&
    "mfaRequired" in value &&
    value.mfaRequired === true
  );
}
