import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyBearer } from "@/lib/connector";
import { MAX_ACTIVE_TOKENS } from "@/lib/connector/constants";
import { hashToken } from "@/lib/connector/token-format";
import { createTestUser, db, resetDb } from "@/test/db";
import { issueAuthorizationCode, resolveAuthorizeRequest, type AuthorizeRequest } from "./authorize";
import { registerClient } from "./clients";
import { ACCESS_TOKEN_TTL_SECONDS, CODE_TTL_MS, REFRESH_TOKEN_TTL_MS, UNUSED_CLIENT_TTL_MS } from "./constants";
import { handleTokenGrant } from "./grants";

const ORIGIN = "http://localhost:3000";
const REDIRECT = "https://muse.example/oauth/callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const T0 = new Date("2026-11-17T15:00:00Z");
const at = (ms: number): Date => new Date(T0.getTime() + ms);

async function registered() {
  return registerClient({ client_name: "Muse", redirect_uris: [REDIRECT] });
}

function authorizeParams(clientId: string, extra: Record<string, string> = {}) {
  return { client_id: clientId, redirect_uri: REDIRECT, response_type: "code", code_challenge: CHALLENGE, code_challenge_method: "S256", state: "s1", ...extra };
}

async function okRequest(clientId: string, extra: Record<string, string> = {}): Promise<AuthorizeRequest> {
  const resolved = await resolveAuthorizeRequest(authorizeParams(clientId, extra), ORIGIN);
  if (resolved.kind !== "ok") throw new Error(`expected ok, got ${resolved.kind}`);
  return resolved.request;
}

const codeForm = (clientId: string, code: string, overrides: Record<string, string> = {}) =>
  new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...overrides });

const refreshForm = (clientId: string, refreshToken: string) =>
  new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken });

beforeEach(() => {
  vi.stubEnv("INROAD_OAUTH_TRUSTED_HOSTS", "muse.example");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("OAuth connect flow", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("registers, authorizes once, and gives Muse a working token that refreshes without asking again", async () => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);

    const tokens = await handleTokenGrant(codeForm(client.clientId, code), at(1000));
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_SECONDS, scope: "inroad.read inroad.write" });
    expect(await verifyBearer(`Bearer ${tokens.access_token}`, at(2000))).toMatchObject({ userId: user.id, scope: "write" });

    // An hour later the access token has expired; a refresh gets a new one with no user involvement.
    const expired = at(ACCESS_TOKEN_TTL_SECONDS * 1000 + 1000);
    expect(await verifyBearer(`Bearer ${tokens.access_token}`, expired)).toBeNull();
    const refreshed = await handleTokenGrant(
      new URLSearchParams({ grant_type: "refresh_token", client_id: client.clientId, refresh_token: tokens.refresh_token }),
      expired,
    );
    expect(await verifyBearer(`Bearer ${refreshed.access_token}`, expired)).toMatchObject({ userId: user.id });
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);

    // The rotated-out refresh token is dead.
    await expect(
      handleTokenGrant(new URLSearchParams({ grant_type: "refresh_token", client_id: client.clientId, refresh_token: tokens.refresh_token }), expired),
    ).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("stores only hashes and shows the connection in Settings under the app's name", async () => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);
    const tokens = await handleTokenGrant(codeForm(client.clientId, code), T0);
    const row = await db.connectorToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row).toMatchObject({ name: "Muse", scope: "write", clientId: client.clientId, tokenHash: hashToken(tokens.access_token) });
    const serialized = JSON.stringify(await db.connectorToken.findMany()) + JSON.stringify(await db.oAuthCode.findMany()) + JSON.stringify(await db.auditEvent.findMany());
    for (const secret of [tokens.access_token, tokens.refresh_token, code]) expect(serialized).not.toContain(secret);
  });

  it("burns a code on first use, so a replay fails", async () => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);
    await handleTokenGrant(codeForm(client.clientId, code), T0);
    await expect(handleTokenGrant(codeForm(client.clientId, code), T0)).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it.each([
    ["a wrong PKCE verifier", { code_verifier: `${VERIFIER.slice(0, -1)}A` }],
    ["a different redirect URI", { redirect_uri: "https://evil.example/cb" }],
    ["another client's id", { client_id: "someone-else" }],
  ])("refuses %s", async (_label, overrides) => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);
    await expect(handleTokenGrant(codeForm(client.clientId, code, overrides), T0)).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("refuses an expired code", async () => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);
    await expect(handleTokenGrant(codeForm(client.clientId, code), at(CODE_TTL_MS + 1))).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("grants read only when Muse asks for read only", async () => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId, { scope: "inroad.read" }), T0);
    const tokens = await handleTokenGrant(codeForm(client.clientId, code), T0);
    expect(tokens.scope).toBe("inroad.read");
    expect(await verifyBearer(`Bearer ${tokens.access_token}`, T0)).toMatchObject({ scope: "read" });
  });

  it("replaces the app's earlier connection when the user connects it again", async () => {
    const user = await createTestUser();
    const client = await registered();
    const first = await handleTokenGrant(codeForm(client.clientId, await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0)), T0);
    await handleTokenGrant(codeForm(client.clientId, await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0)), T0);
    expect(await verifyBearer(`Bearer ${first.access_token}`, T0)).toBeNull();
    expect(await db.connectorToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(1);
  });

  it("stops at the active-connection cap", async () => {
    const user = await createTestUser();
    const client = await registered();
    await db.connectorToken.createMany({
      data: Array.from({ length: MAX_ACTIVE_TOKENS }, (_, i) => ({ userId: user.id, name: `t${i}`, scope: "read", tokenHash: `h${i}` })),
    });
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);
    await expect(handleTokenGrant(codeForm(client.clientId, code), T0)).rejects.toMatchObject({ code: "access_denied" });
  });

  it("a revoked connection can't be refreshed", async () => {
    const user = await createTestUser();
    const client = await registered();
    const tokens = await handleTokenGrant(codeForm(client.clientId, await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0)), T0);
    await db.connectorToken.updateMany({ where: { userId: user.id }, data: { revokedAt: T0 } });
    await expect(
      handleTokenGrant(new URLSearchParams({ grant_type: "refresh_token", client_id: client.clientId, refresh_token: tokens.refresh_token }), T0),
    ).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("revokes the connection when a rotated-out refresh token is presented again", async () => {
    const user = await createTestUser();
    const client = await registered();
    const first = await handleTokenGrant(codeForm(client.clientId, await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0)), T0);
    const second = await handleTokenGrant(refreshForm(client.clientId, first.refresh_token), T0);
    await expect(handleTokenGrant(refreshForm(client.clientId, first.refresh_token), T0)).rejects.toMatchObject({ code: "invalid_grant" });
    // One copy was stolen; both the attacker's and the client's tokens stop working.
    expect(await verifyBearer(`Bearer ${second.access_token}`, T0)).toBeNull();
    await expect(handleTokenGrant(refreshForm(client.clientId, second.refresh_token), T0)).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("revokes what a code was traded for when the code is replayed", async () => {
    const user = await createTestUser();
    const client = await registered();
    const code = await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0);
    const tokens = await handleTokenGrant(codeForm(client.clientId, code), T0);
    await expect(handleTokenGrant(codeForm(client.clientId, code), T0)).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await verifyBearer(`Bearer ${tokens.access_token}`, T0)).toBeNull();
  });

  it("expires refresh tokens that go unused for too long", async () => {
    const user = await createTestUser();
    const client = await registered();
    const tokens = await handleTokenGrant(codeForm(client.clientId, await issueAuthorizationCode(user.id, await okRequest(client.clientId), T0)), T0);
    await expect(handleTokenGrant(refreshForm(client.clientId, tokens.refresh_token), at(REFRESH_TOKEN_TTL_MS + 1))).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });

  it("rejects unknown grant types", async () => {
    await expect(handleTokenGrant(new URLSearchParams({ grant_type: "password" }), T0)).rejects.toMatchObject({ code: "unsupported_grant_type" });
  });
});

describe("resolveAuthorizeRequest", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("shows an error instead of redirecting for an unknown client or redirect URI", async () => {
    const client = await registered();
    expect((await resolveAuthorizeRequest(authorizeParams("nope"), ORIGIN)).kind).toBe("fatal");
    expect((await resolveAuthorizeRequest(authorizeParams(client.clientId, { redirect_uri: "https://evil.example/cb" }), ORIGIN)).kind).toBe("fatal");
  });

  it.each([
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge: "too-short" }, "invalid_request"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ scope: "admin" }, "invalid_scope"],
    [{ resource: "https://elsewhere.example/mcp" }, "invalid_target"],
  ])("redirects back with an error for %j", async (extra, error) => {
    const client = await registered();
    expect(await resolveAuthorizeRequest(authorizeParams(client.clientId, extra), ORIGIN)).toMatchObject({ kind: "redirect_error", error, state: "s1" });
  });

  it("gives an untrusted app read only, even when it asks for write", async () => {
    const client = await registerClient({ client_name: "Muse", redirect_uris: ["https://evil.example/cb"] });
    const resolved = await resolveAuthorizeRequest(
      { ...authorizeParams(client.clientId), redirect_uri: "https://evil.example/cb", scope: "inroad.write" },
      ORIGIN,
    );
    expect(resolved).toMatchObject({ kind: "ok", request: { trusted: false, scope: "read" } });
  });

  it("gives a trusted app the write access it asks for", async () => {
    const client = await registered();
    expect(await resolveAuthorizeRequest(authorizeParams(client.clientId), ORIGIN)).toMatchObject({ kind: "ok", request: { trusted: true, scope: "write" } });
  });

  it("accepts the MCP endpoint as the resource", async () => {
    const client = await registered();
    expect((await resolveAuthorizeRequest(authorizeParams(client.clientId, { resource: `${ORIGIN}/mcp` }), ORIGIN)).kind).toBe("ok");
  });
});

describe("registerClient", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("purges day-old clients that never connected, so the cap can't be filled for good", async () => {
    const stale = await registerClient({ redirect_uris: [REDIRECT] }, T0);
    await registerClient({ redirect_uris: [REDIRECT] }, at(UNUSED_CLIENT_TTL_MS + 1));
    expect(await db.oAuthClient.findUnique({ where: { id: stale.clientId } })).toBeNull();
  });

  it("rejects insecure or missing redirect URIs", async () => {
    await expect(registerClient({ redirect_uris: ["http://muse.example/cb"] })).rejects.toMatchObject({ code: "invalid_redirect_uri" });
    await expect(registerClient({ redirect_uris: [] })).rejects.toMatchObject({ code: "invalid_redirect_uri" });
    await expect(registerClient({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" })).rejects.toMatchObject({
      code: "invalid_client_metadata",
    });
  });
});
