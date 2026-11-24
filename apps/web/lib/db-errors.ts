// Network-level codes that mean "Postgres isn't reachable" (tunnel down, VPS
// asleep, wrong host) rather than a bad query.
const UNREACHABLE = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]);

/** True when `e` (or, for node's dual-stack AggregateError, any inner error) is a connection failure. */
export function isDbUnreachable(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const { code, errors, cause } = e as { code?: unknown; errors?: unknown; cause?: unknown };
  if (typeof code === "string" && UNREACHABLE.has(code)) return true;
  if (Array.isArray(errors) && errors.some(isDbUnreachable)) return true;
  return cause !== undefined && cause !== e && isDbUnreachable(cause);
}

/**
 * Plain Error thrown in place of pg's AggregateError. A raw AggregateError escaping
 * a Server Component crashes Next's dev error serializer ("object null is not
 * iterable" as an uncaughtException) and leaves a blank 500; a plain Error reaches
 * the app/error.tsx boundary normally.
 */
export class DbUnavailableError extends Error {
  constructor() {
    super("Can't reach the database. If you're developing locally, check the SSH tunnel on port 55432 is open.");
    this.name = "DbUnavailableError";
  }
}
