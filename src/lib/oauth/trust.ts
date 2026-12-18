import type { ConnectorScope } from "@/lib/types";

// Which OAuth clients may get read-and-write access. Registration is open (RFC 7591), so anyone can register an
// app that calls itself "Muse". Write access lets a client send the user's resume without asking each time, so
// it is granted only to clients whose redirect URI is on a host the deployment trusts (INROAD_OAUTH_TRUSTED_HOSTS,
// comma-separated, e.g. Muse's callback host) or on loopback for local development. Everyone else gets read only.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function trustedHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const hosts = (env.INROAD_OAUTH_TRUSTED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return new Set(hosts);
}

/** True when the redirect URI's host is configured as trusted, or is loopback outside production. */
export function isTrustedRedirect(redirectUri: string, env: NodeJS.ProcessEnv = process.env): boolean {
  let host: string;
  try {
    host = new URL(redirectUri).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (trustedHosts(env).has(host)) return true;
  return env.NODE_ENV !== "production" && LOOPBACK_HOSTS.has(host);
}

/** Untrusted clients are capped at read, whatever they ask for. */
export const effectiveScope = (requested: ConnectorScope, trusted: boolean): ConnectorScope => (trusted ? requested : "read");
