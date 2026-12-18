import "server-only";
import { createRateLimiter, type RateLimiter } from "@/mcp/http/rate-limit";
import { isOAuthError } from "./errors";

// Shared HTTP plumbing for the OAuth endpoints: JSON bodies, no caching, CORS for browser-based MCP clients,
// RFC 6749 error bodies, and an in-memory rate limit per client IP.

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
} as const;

const BASE_HEADERS = { "Cache-Control": "no-store", Pragma: "no-cache", ...CORS_HEADERS } as const;

export const oauthJson = (body: unknown, status = 200): Response => Response.json(body, { status, headers: BASE_HEADERS });

export const preflight = (): Response => new Response(null, { status: 204, headers: CORS_HEADERS });

/** Turn a thrown error into an RFC 6749 error response. Unknown errors are logged and hidden. */
export function oauthErrorResponse(error: unknown, endpoint: string): Response {
  if (isOAuthError(error)) return oauthJson({ error: error.code, error_description: error.description }, error.status);
  console.error(`[oauth] ${endpoint} failed`, { error: error instanceof Error ? error.message : String(error) });
  return oauthJson({ error: "server_error", error_description: "Something went wrong." }, 500);
}

/**
 * The rate-limit key. X-Forwarded-For is client-controlled unless a proxy we run appends to it, so it is used
 * only when INROAD_TRUST_PROXY=1, and then only its last hop (the one our proxy added). Otherwise every caller
 * shares one bucket, which a spoofed header can't escape.
 */
export function clientKey(request: Request, env: NodeJS.ProcessEnv = process.env): string {
  if (env.INROAD_TRUST_PROXY !== "1") return "all";
  const hops = request.headers.get("x-forwarded-for")?.split(",").map((hop) => hop.trim()).filter(Boolean) ?? [];
  return hops.at(-1) ?? "all";
}

export function rateLimited(limiter: RateLimiter, request: Request): Response | null {
  const decision = limiter.take(clientKey(request));
  if (decision.allowed) return null;
  return Response.json(
    { error: "slow_down", error_description: "Too many requests. Try again shortly." },
    { status: 429, headers: { ...BASE_HEADERS, "Retry-After": String(decision.retryAfterSeconds) } },
  );
}

export const registerLimiter = createRateLimiter({ capacity: 30, windowMs: 60 * 60_000 });
export const tokenLimiter = createRateLimiter({ capacity: 120, windowMs: 60_000 });
