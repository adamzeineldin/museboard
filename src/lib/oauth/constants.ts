// OAuth 2.1 settings for "Connect Inroad" in Muse (docs/MCP.md "Authentication").

/** An authorization code must be redeemed within this long. */
export const CODE_TTL_MS = 5 * 60_000;
/** Access tokens from the OAuth flow expire; the client refreshes them without asking the user again. */
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_PREFIX = "inrr_";
/** A refresh token unused for this long stops working; each refresh slides the window. */
export const REFRESH_TOKEN_TTL_MS = 60 * 24 * 60 * 60_000;
/** Registered clients with no connection are purged after this long, so the client cap can't be filled for good. */
export const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60_000;
export const CLIENT_NAME_MAX = 60;
export const MAX_REDIRECT_URIS = 5;
export const REDIRECT_URI_MAX = 2000;
/** Registered clients, across all users. Registration is unauthenticated, so it is capped and rate limited. */
export const MAX_CLIENTS = 1000;

export const OAUTH_PATHS = {
  authorize: "/oauth/authorize",
  token: "/api/oauth/token",
  register: "/api/oauth/register",
} as const;
