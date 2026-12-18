import { OAuthError } from "@/lib/oauth/errors";
import { handleTokenGrant } from "@/lib/oauth/grants";
import { oauthErrorResponse, oauthJson, preflight, rateLimited, tokenLimiter } from "@/lib/oauth/http";

// POST /api/oauth/token: authorization_code (with PKCE) and refresh_token grants.

const MAX_BODY_BYTES = 8 * 1024;

export async function POST(request: Request): Promise<Response> {
  const limited = rateLimited(tokenLimiter, request);
  if (limited) return limited;
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
      throw new OAuthError("invalid_request", "Send the request as application/x-www-form-urlencoded.");
    }
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) throw new OAuthError("invalid_request", "Request body is too large.");
    return oauthJson(await handleTokenGrant(new URLSearchParams(text)));
  } catch (error) {
    return oauthErrorResponse(error, "token");
  }
}

export const OPTIONS = preflight;
