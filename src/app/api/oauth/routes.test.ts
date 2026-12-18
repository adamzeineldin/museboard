import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as asMetadataGET } from "@/app/.well-known/oauth-authorization-server/route";
import { issueAuthorizationCode, resolveAuthorizeRequest } from "@/lib/oauth/authorize";
import { createTestUser, resetDb } from "@/test/db";
import { POST as registerPOST } from "./register/route";
import { POST as tokenPOST } from "./token/route";

const ORIGIN = "http://localhost:3000";
const REDIRECT = "https://muse.example/oauth/callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

const register = (body: unknown, ip = "10.0.0.1") =>
  registerPOST(new Request(`${ORIGIN}/api/oauth/register`, { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify(body) }));

const token = (form: Record<string, string>, contentType = "application/x-www-form-urlencoded") =>
  tokenPOST(new Request(`${ORIGIN}/api/oauth/token`, { method: "POST", headers: { "content-type": contentType }, body: new URLSearchParams(form).toString() }));

describe("OAuth HTTP endpoints", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("advertises the endpoints Muse discovers", async () => {
    const body = await (await asMetadataGET()).json();
    expect(body).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
  });

  it("registers a client, then trades a code for tokens with no-store caching", async () => {
    const registered = await register({ client_name: "Muse", redirect_uris: [REDIRECT] });
    expect(registered.status).toBe(201);
    const client = await registered.json();
    expect(client).toMatchObject({ client_name: "Muse", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });

    const user = await createTestUser();
    const resolved = await resolveAuthorizeRequest(
      { client_id: client.client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: CHALLENGE, code_challenge_method: "S256" },
      ORIGIN,
    );
    if (resolved.kind !== "ok") throw new Error("authorize should resolve");
    const code = await issueAuthorizationCode(user.id, resolved.request);

    const response = await token({ grant_type: "authorization_code", client_id: client.client_id, code, redirect_uri: REDIRECT, code_verifier: VERIFIER });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ token_type: "Bearer", access_token: expect.stringMatching(/^inr_/), refresh_token: expect.stringMatching(/^inrr_/) });
  });

  it("returns RFC 6749 errors", async () => {
    const bad = await token({ grant_type: "authorization_code", client_id: "x", code: "nope", redirect_uri: REDIRECT, code_verifier: VERIFIER });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_grant" });

    const json = await token({ grant_type: "refresh_token" }, "application/json");
    expect(await json.json()).toMatchObject({ error: "invalid_request" });

    const registration = await register({ redirect_uris: ["http://muse.example/cb"] }, "10.0.0.2");
    expect(registration.status).toBe(400);
    expect(await registration.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rate limits registration per caller behind a trusted proxy, keyed on the hop the proxy added", async () => {
    vi.stubEnv("INROAD_TRUST_PROXY", "1");
    const statuses: number[] = [];
    // The client-supplied first hop changes every time; the proxy-added last hop does not.
    for (let i = 0; i < 31; i += 1) statuses.push((await register({ redirect_uris: [REDIRECT] }, `1.2.3.${i}, 10.9.9.9`)).status);
    expect(statuses.slice(0, 30).every((status) => status === 201)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("can't be dodged by spoofing X-Forwarded-For when no proxy is trusted", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await register({ redirect_uris: [REDIRECT] }, `7.7.7.${i}`)).status);
    expect(statuses).toContain(429);
  });
});
