import { createHash } from "node:crypto";
import { OAUTH_SCOPES } from "@/lib/connector/constants";
import { hashesEqual } from "@/lib/connector/token-format";
import type { ConnectorScope } from "@/lib/types";
import { REDIRECT_URI_MAX } from "./constants";

// Pure OAuth checks: redirect URIs, scopes and PKCE. No DB access.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** RFC 7636 §4.1: 43-128 characters from the unreserved set. */
const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
/** A base64url SHA-256 digest is always 43 characters. */
export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** https anywhere, plain http only on loopback (local MCP clients). No fragments or credentials. */
export function isAllowedRedirectUri(value: string): boolean {
  if (value.length > REDIRECT_URI_MAX) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || value.includes("#") || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

const KNOWN_SCOPES = new Set<string>(Object.values(OAUTH_SCOPES));

/** The connector scope a request asks for: write unless only read is named. Null when it names an unknown scope. */
export function parseRequestedScope(value: string | null | undefined): ConnectorScope | null {
  const names = (value ?? "").split(" ").filter(Boolean);
  if (names.some((name) => !KNOWN_SCOPES.has(name))) return null;
  if (names.length === 0 || names.includes(OAUTH_SCOPES.write)) return "write";
  return "read";
}

/** The OAuth scope string for a grant. Write includes read. */
export function scopeString(scope: ConnectorScope): string {
  return scope === "write" ? `${OAUTH_SCOPES.read} ${OAUTH_SCOPES.write}` : OAUTH_SCOPES.read;
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge sent to the authorize page. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER_PATTERN.test(verifier)) return false;
  const computed = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return hashesEqual(computed, challenge);
}
