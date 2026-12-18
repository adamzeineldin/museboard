import { authorizationServerMetadata } from "@/lib/oauth/metadata";
import { appOrigin } from "@/mcp/http/config";

// RFC 8414 authorization server metadata: how Muse finds the register, authorize and token endpoints.

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    return Response.json(authorizationServerMetadata(appOrigin()), {
      headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
    });
  } catch (error) {
    console.error("[well-known] authorization-server metadata failed", { error: error instanceof Error ? error.message : String(error) });
    return Response.json({ error: "server_error" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
