// RFC 6749 §5.2 / RFC 7591 §3.2.2 error codes. The description is safe to show the client: no secrets, no ids.

export type OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "invalid_scope"
  | "invalid_target"
  | "unsupported_response_type"
  | "invalid_redirect_uri"
  | "invalid_client_metadata"
  | "access_denied"
  | "temporarily_unavailable"
  | "server_error";

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    readonly description: string,
    readonly status: number = 400,
  ) {
    super(description);
    this.name = "OAuthError";
  }
}

export const isOAuthError = (error: unknown): error is OAuthError => error instanceof OAuthError;
