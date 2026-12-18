import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isAllowedRedirectUri, parseRequestedScope, scopeString, verifyPkce } from "./params";

const challengeFor = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

describe("isAllowedRedirectUri", () => {
  it.each(["https://muse.example/oauth/callback", "https://a.b.c/cb?x=1", "http://localhost:6274/cb", "http://127.0.0.1/cb", "http://[::1]:9/cb"])(
    "accepts %s",
    (uri) => expect(isAllowedRedirectUri(uri)).toBe(true),
  );

  it.each([
    "http://muse.example/cb", // plain http off localhost
    "https://muse.example/cb#frag",
    "https://user:pw@muse.example/cb",
    "javascript:alert(1)",
    "data:text/html,hi",
    "ftp://muse.example/cb",
    "/relative/cb",
    "not a url",
    `https://muse.example/${"a".repeat(2100)}`,
  ])("rejects %s", (uri) => expect(isAllowedRedirectUri(uri)).toBe(false));
});

describe("parseRequestedScope", () => {
  it("defaults to write when no scope is asked for", () => {
    expect(parseRequestedScope(undefined)).toBe("write");
    expect(parseRequestedScope("  ")).toBe("write");
  });
  it("grants read only when only read is asked for", () => {
    expect(parseRequestedScope("inroad.read")).toBe("read");
  });
  it("grants write when write is asked for, in any order", () => {
    expect(parseRequestedScope("inroad.write inroad.read")).toBe("write");
    expect(parseRequestedScope("inroad.write")).toBe("write");
  });
  it("rejects unknown scopes", () => {
    expect(parseRequestedScope("inroad.read admin")).toBeNull();
  });
});

describe("scopeString", () => {
  it("names every scope the grant covers", () => {
    expect(scopeString("write")).toBe("inroad.read inroad.write");
    expect(scopeString("read")).toBe("inroad.read");
  });
});

describe("verifyPkce", () => {
  it("accepts the verifier that hashes to the S256 challenge", () => {
    expect(verifyPkce(VERIFIER, challengeFor(VERIFIER))).toBe(true);
  });
  it("rejects a different verifier", () => {
    expect(verifyPkce(`${VERIFIER.slice(0, -1)}x`, challengeFor(VERIFIER))).toBe(false);
  });
  it("rejects verifiers that break RFC 7636 length or charset", () => {
    expect(verifyPkce("short", challengeFor("short"))).toBe(false);
    const bad = `${"a".repeat(42)}!`;
    expect(verifyPkce(bad, challengeFor(bad))).toBe(false);
  });
});
