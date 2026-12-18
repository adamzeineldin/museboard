import { registerClient } from "@/lib/oauth/clients";
import { OAuthError } from "@/lib/oauth/errors";
import { oauthErrorResponse, oauthJson, preflight, rateLimited, registerLimiter } from "@/lib/oauth/http";

// POST /api/oauth/register: RFC 7591 dynamic client registration (public clients only, PKCE required later).

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request): Promise<Response> {
  const limited = rateLimited(registerLimiter, request);
  if (limited) return limited;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) throw new OAuthError("invalid_client_metadata", "Request body is too large.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new OAuthError("invalid_client_metadata", "Send the client metadata as JSON.");
    }
    const client = await registerClient(body);
    return oauthJson(
      {
        client_id: client.clientId,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      201,
    );
  } catch (error) {
    return oauthErrorResponse(error, "register");
  }
}

export const OPTIONS = preflight;
