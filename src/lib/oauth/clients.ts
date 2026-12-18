import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { CLIENT_NAME_MAX, MAX_CLIENTS, MAX_REDIRECT_URIS, UNUSED_CLIENT_TTL_MS } from "./constants";
import { OAuthError } from "./errors";
import { isAllowedRedirectUri } from "./params";

// RFC 7591 dynamic client registration. Clients are public (no secret); PKCE protects the code exchange.

export interface RegisteredClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  createdAt: Date;
}

const registrationSchema = z.object({
  client_name: z.string().trim().min(1).max(CLIENT_NAME_MAX).optional(),
  redirect_uris: z.array(z.string()).min(1).max(MAX_REDIRECT_URIS),
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).optional(),
  response_types: z.array(z.literal("code")).optional(),
});

const urisSchema = z.array(z.string());

function toClient(row: { id: string; name: string; redirectUris: unknown; createdAt: Date }): RegisteredClient {
  return { clientId: row.id, name: row.name, redirectUris: urisSchema.parse(row.redirectUris), createdAt: row.createdAt };
}

/** Clients older than a day that never got a connection (and have no live codes) are dropped. */
async function purgeUnusedClients(now: Date): Promise<void> {
  await db.oAuthClient.deleteMany({
    where: {
      createdAt: { lt: new Date(now.getTime() - UNUSED_CLIENT_TTL_MS) },
      tokens: { none: {} },
      codes: { none: { expiresAt: { gt: now } } },
    },
  });
}

export async function registerClient(body: unknown, now: Date = new Date()): Promise<RegisteredClient> {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "redirect_uris") throw new OAuthError("invalid_redirect_uri", "Send 1 to 5 redirect_uris.");
    throw new OAuthError("invalid_client_metadata", `Invalid client metadata${typeof field === "string" ? `: ${field}` : ""}.`);
  }
  const uris = [...new Set(parsed.data.redirect_uris)];
  if (!uris.every(isAllowedRedirectUri)) {
    throw new OAuthError("invalid_redirect_uri", "Redirect URIs must be https (or http on localhost), without a fragment.");
  }
  await purgeUnusedClients(now);
  if ((await db.oAuthClient.count()) >= MAX_CLIENTS) {
    throw new OAuthError("temporarily_unavailable", "Registration is closed right now. Try again later.", 503);
  }
  const row = await db.oAuthClient.create({ data: { name: parsed.data.client_name ?? "Muse", redirectUris: uris, createdAt: now } });
  return toClient(row);
}

export async function findClient(clientId: string | null | undefined): Promise<RegisteredClient | null> {
  if (!clientId || clientId.length > 100) return null;
  const row = await db.oAuthClient.findUnique({ where: { id: clientId } });
  return row ? toClient(row) : null;
}
