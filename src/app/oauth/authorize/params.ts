import type { AuthorizeParams } from "@/lib/oauth/authorize";

// The authorize query parameters the consent page reads and carries through its form.

export const AUTHORIZE_PARAM_NAMES = [
  "client_id",
  "redirect_uri",
  "response_type",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "state",
  "resource",
] as const satisfies readonly (keyof AuthorizeParams)[];

const MAX_PARAM = 2048;

export function pickAuthorizeParams(read: (name: string) => unknown): AuthorizeParams {
  const entries = AUTHORIZE_PARAM_NAMES.flatMap((name) => {
    const raw = read(name);
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === "string" && value.length <= MAX_PARAM ? [[name, value] as const] : [];
  });
  return Object.fromEntries(entries);
}
