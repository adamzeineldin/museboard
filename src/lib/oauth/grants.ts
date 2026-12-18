import "server-only";
import { writeAudit } from "@/lib/audit";
import { MAX_ACTIVE_TOKENS } from "@/lib/connector/constants";
import { generateRandomToken, generateTokenPlaintext, hashToken } from "@/lib/connector/token-format";
import { db } from "@/lib/db";
import { connectorScopeSchema, type ConnectorScope } from "@/lib/types";
import { findClient } from "./clients";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_PREFIX, REFRESH_TOKEN_TTL_MS } from "./constants";
import { OAuthError } from "./errors";
import { scopeString, verifyPkce } from "./params";

// The token endpoint's two grants. Tokens are ConnectorToken rows, so they show up (and can be revoked) in
// Settings → Connect Muse next to hand-made tokens. Only hashes are stored.

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const MAX_PARAM = 512;

const badGrant = (): OAuthError => new OAuthError("invalid_grant", "The code or refresh token is invalid, expired or already used.");

function param(form: URLSearchParams, name: string): string {
  const value = form.get(name);
  if (!value || value.length > MAX_PARAM) throw new OAuthError("invalid_request", `Missing or invalid ${name}.`);
  return value;
}

interface Secrets {
  access: string;
  refresh: string;
  expiresAt: Date;
  refreshExpiresAt: Date;
}

function freshSecrets(now: Date): Secrets {
  return {
    access: generateTokenPlaintext(),
    refresh: generateRandomToken(REFRESH_TOKEN_PREFIX),
    expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000),
    refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
  };
}

async function revokeConnection(tokenId: string, now: Date, reason: string): Promise<void> {
  const { count } = await db.connectorToken.updateMany({ where: { id: tokenId, revokedAt: null }, data: { revokedAt: now } });
  if (count === 0) return;
  const row = await db.connectorToken.findUnique({ where: { id: tokenId }, select: { userId: true, name: true } });
  if (row) await writeAudit(row.userId, "inroad", "connector.token_revoked", { tokenId, name: row.name, reason });
}

const respond = (secrets: { access: string; refresh: string }, scope: ConnectorScope): TokenResponse => ({
  access_token: secrets.access,
  token_type: "Bearer",
  expires_in: ACCESS_TOKEN_TTL_SECONDS,
  refresh_token: secrets.refresh,
  scope: scopeString(scope),
});

/** authorization_code: redeem a one-time code with its PKCE verifier. A code is burned on its first use, valid or not. */
export async function exchangeAuthorizationCode(form: URLSearchParams, now: Date = new Date()): Promise<TokenResponse> {
  const code = param(form, "code");
  const clientId = param(form, "client_id");
  const redirectUri = param(form, "redirect_uri");
  const verifier = param(form, "code_verifier");

  const row = await db.oAuthCode.findUnique({ where: { codeHash: hashToken(code) } });
  if (!row) throw badGrant();
  const burned = await db.oAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (burned.count === 0) {
    // A code presented twice may have been intercepted: revoke whatever it was already traded for.
    if (row.tokenId) await revokeConnection(row.tokenId, now, "authorization_code_replayed");
    throw badGrant();
  }
  if (row.expiresAt <= now) throw badGrant();
  if (row.clientId !== clientId || row.redirectUri !== redirectUri || !verifyPkce(verifier, row.codeChallenge)) throw badGrant();
  const scope = connectorScopeSchema.parse(row.scope);
  const client = await findClient(clientId);
  if (!client) throw badGrant();

  const secrets = freshSecrets(now);
  const record = await db.$transaction(async (tx) => {
    // Connecting the same app again replaces its earlier connection instead of piling up tokens.
    await tx.connectorToken.updateMany({ where: { userId: row.userId, clientId, revokedAt: null }, data: { revokedAt: now } });
    const active = await tx.connectorToken.count({ where: { userId: row.userId, revokedAt: null } });
    if (active >= MAX_ACTIVE_TOKENS) {
      throw new OAuthError("access_denied", `The user has ${MAX_ACTIVE_TOKENS} active connections. They must revoke one in Inroad first.`);
    }
    return tx.connectorToken.create({
      data: {
        userId: row.userId,
        name: client.name,
        scope,
        clientId,
        tokenHash: hashToken(secrets.access),
        refreshHash: hashToken(secrets.refresh),
        expiresAt: secrets.expiresAt,
        refreshExpiresAt: secrets.refreshExpiresAt,
      },
      select: { id: true, name: true, scope: true },
    });
  });
  await db.oAuthCode.update({ where: { id: row.id }, data: { tokenId: record.id } });
  await writeAudit(row.userId, "user", "connector.token_created", { tokenId: record.id, name: record.name, scope: record.scope, via: "oauth" });
  return respond(secrets, scope);
}

/**
 * refresh_token: rotate. The old refresh token stops working the moment a new one is issued, and presenting it
 * again (RFC 9700 §4.14 reuse detection) revokes the whole connection, since one of the two copies was stolen.
 */
export async function refreshAccessToken(form: URLSearchParams, now: Date = new Date()): Promise<TokenResponse> {
  const refresh = param(form, "refresh_token");
  const clientId = param(form, "client_id");
  const oldHash = hashToken(refresh);
  const row = await db.connectorToken.findUnique({ where: { refreshHash: oldHash } });
  if (!row) {
    const reused = await db.connectorToken.findUnique({ where: { prevRefreshHash: oldHash }, select: { id: true } });
    if (reused) await revokeConnection(reused.id, now, "refresh_token_reused");
    throw badGrant();
  }
  if (row.revokedAt || row.clientId !== clientId || (row.refreshExpiresAt && row.refreshExpiresAt <= now)) throw badGrant();
  const scope = connectorScopeSchema.parse(row.scope);

  const secrets = freshSecrets(now);
  const rotated = await db.connectorToken.updateMany({
    where: { id: row.id, refreshHash: oldHash, revokedAt: null },
    data: {
      tokenHash: hashToken(secrets.access),
      refreshHash: hashToken(secrets.refresh),
      prevRefreshHash: oldHash,
      expiresAt: secrets.expiresAt,
      refreshExpiresAt: secrets.refreshExpiresAt,
    },
  });
  if (rotated.count === 0) throw badGrant();
  return respond(secrets, scope);
}

/** Dispatch a token endpoint request (application/x-www-form-urlencoded body). */
export async function handleTokenGrant(form: URLSearchParams, now: Date = new Date()): Promise<TokenResponse> {
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") return exchangeAuthorizationCode(form, now);
  if (grantType === "refresh_token") return refreshAccessToken(form, now);
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
}
