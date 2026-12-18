import { OAUTH_SCOPES } from "@/lib/connector/constants";
import { mcpEndpoint } from "./config";

// RFC 9728 OAuth 2.0 Protected Resource Metadata for the /mcp endpoint.

export interface ProtectedResourceMetadata {
  resource: string;
  resource_name: string;
  scopes_supported: string[];
  bearer_methods_supported: string[];
  authorization_servers: string[];
}

export function protectedResourceMetadata(origin: string): ProtectedResourceMetadata {
  return {
    resource: mcpEndpoint(origin),
    resource_name: "Inroad",
    scopes_supported: [OAUTH_SCOPES.read, OAUTH_SCOPES.write],
    bearer_methods_supported: ["header"],
    // Inroad is its own authorization server (MCP authorization spec: RFC 8414 metadata, RFC 7591 registration,
    // PKCE). Tokens made by hand in Settings → Connect Muse keep working alongside it.
    // TODO(muse-docs): confirm Muse's redirect URIs and scope handling against Meta's docs.
    authorization_servers: [origin],
  };
}
