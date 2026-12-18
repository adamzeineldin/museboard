import { describe, expect, it } from "vitest";
import { effectiveScope, isTrustedRedirect } from "./trust";

const env = (vars: Record<string, string>): NodeJS.ProcessEnv => ({ NODE_ENV: "test", ...vars }) as NodeJS.ProcessEnv;

describe("isTrustedRedirect", () => {
  it("trusts configured hosts exactly, case-insensitively", () => {
    const e = env({ INROAD_OAUTH_TRUSTED_HOSTS: "muse.example, Callback.Muse.example" });
    expect(isTrustedRedirect("https://muse.example/cb", e)).toBe(true);
    expect(isTrustedRedirect("https://callback.muse.example/cb", e)).toBe(true);
    expect(isTrustedRedirect("https://evil.muse.example.attacker.test/cb", e)).toBe(false);
    expect(isTrustedRedirect("https://evil.test/cb", e)).toBe(false);
  });

  it("trusts loopback only outside production", () => {
    expect(isTrustedRedirect("http://localhost:6274/cb", env({}))).toBe(true);
    expect(isTrustedRedirect("http://localhost:6274/cb", env({ NODE_ENV: "production" }))).toBe(false);
  });

  it("trusts nothing else by default", () => {
    expect(isTrustedRedirect("https://muse.example/cb", env({}))).toBe(false);
    expect(isTrustedRedirect("not a url", env({}))).toBe(false);
  });
});

describe("effectiveScope", () => {
  it("caps untrusted clients at read", () => {
    expect(effectiveScope("write", false)).toBe("read");
    expect(effectiveScope("write", true)).toBe("write");
    expect(effectiveScope("read", true)).toBe("read");
  });
});
