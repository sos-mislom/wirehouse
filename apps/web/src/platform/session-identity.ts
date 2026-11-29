/** Public JWT claims identify local ownership; only the server authenticates. */
export function sessionIdentity(token: string): string {
  try {
    const payload = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (typeof payload.sub === "string" && typeof payload.sid === "string")
      return `${payload.sub}:${payload.sid}`;
  } catch {
    /* Non-session fixture credentials remain isolated. */
  }
  return token;
}
