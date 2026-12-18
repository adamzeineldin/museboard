import "server-only";
import { writeAudit } from "@/lib/audit";
import { generateRandomToken, hashToken } from "@/lib/connector/token-format";
import { db } from "@/lib/db";
import type { ConnectorScope } from "@/lib/types";
import { mcpEndpoint } from "@/mcp/http/config";
import { findClient, type RegisteredClient } from "./clients";
import { CODE_TTL_MS } from "./constants";
import type { OAuthErrorCode } from "./errors";
import { CHALLENGE_PATTERN, parseRequestedScope } from "./params";
import { effectiveScope, isTrustedRedirect } from "./trust";

// The authorize step: validate the request, show the consent page, and on "Allow" issue a one-time code.

const STATE_MAX = 500;

export interface AuthorizeRequest {
  client: RegisteredClient;
  redirectUri: string;
  codeChallenge: string;
  /** Granted scope: what was asked for, capped at read for untrusted clients. */
  scope: ConnectorScope;
  /** Whether the redirect host is trusted. Untrusted clients are shown by host, with a warning. */
  trusted: boolean;
  state: string | null;
}

export type AuthorizeResolution =
  /** The client or redirect URI can't be trusted, so the error is shown here, never redirected (RFC 6749 §4.1.2.1). */
  | { kind: "fatal"; message: string }
  | { kind: "redirect_error"; redirectUri: string; state: string | null; error: OAuthErrorCode; description: string }
  | { kind: "ok"; request: AuthorizeRequest };

export type AuthorizeParams = Partial<Record<
  "client_id" | "redirect_uri" | "response_type" | "code_challenge" | "code_challenge_method" | "scope" | "state" | "resource",
  string
>>;

export async function resolveAuthorizeRequest(params: AuthorizeParams, origin: string): Promise<AuthorizeResolution> {
  const client = await findClient(params.client_id);
  if (!client) return { kind: "fatal", message: "This connection request came from an app Inroad doesn't know. Start again from Muse." };
  const redirectUri = params.redirect_uri;
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return { kind: "fatal", message: "This connection request has a return address Inroad doesn't recognize. Start again from Muse." };
  }
  const state = params.state && params.state.length <= STATE_MAX ? params.state : null;
  const fail = (error: OAuthErrorCode, description: string): AuthorizeResolution => ({ kind: "redirect_error", redirectUri, state, error, description });

  if (params.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  if (params.code_challenge_method !== "S256" || !CHALLENGE_PATTERN.test(params.code_challenge ?? "")) {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  if (params.resource && params.resource !== mcpEndpoint(origin)) return fail("invalid_target", "Unknown resource.");
  const requested = parseRequestedScope(params.scope);
  if (!requested) return fail("invalid_scope", "Unknown scope.");
  const trusted = isTrustedRedirect(redirectUri);
  return {
    kind: "ok",
    request: { client, redirectUri, codeChallenge: params.code_challenge as string, scope: effectiveScope(requested, trusted), trusted, state },
  };
}

/** Build the redirect back to the client: code (or error) plus state and the issuer (RFC 9207). */
export function clientRedirect(redirectUri: string, params: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

/** "Allow": store a hashed one-time code bound to this user, client, redirect URI, PKCE challenge and scope. */
export async function issueAuthorizationCode(userId: string, request: AuthorizeRequest, now: Date = new Date()): Promise<string> {
  const code = generateRandomToken();
  // Housekeeping: codes are useless once expired.
  await db.oAuthCode.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - CODE_TTL_MS) } } });
  await db.oAuthCode.create({
    data: {
      codeHash: hashToken(code),
      clientId: request.client.clientId,
      userId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      scope: request.scope,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    },
  });
  await writeAudit(userId, "user", "connector.oauth_authorized", { clientId: request.client.clientId, name: request.client.name, scope: request.scope });
  return code;
}
