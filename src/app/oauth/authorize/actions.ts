"use server";

import { redirect } from "next/navigation";
import { getSessionUserId } from "@/lib/current-user";
import { clientRedirect, issueAuthorizationCode, resolveAuthorizeRequest } from "@/lib/oauth/authorize";
import { appOrigin } from "@/mcp/http/config";
import { pickAuthorizeParams } from "./params";

// "Allow" / "Cancel" on the consent page. The request is validated again here: nothing from the form is trusted.

export async function decideAuthorization(formData: FormData): Promise<void> {
  const params = pickAuthorizeParams((name) => formData.get(name));
  const origin = appOrigin();
  const userId = await getSessionUserId();
  if (!userId) {
    redirect(`/signin?callbackUrl=${encodeURIComponent(`/oauth/authorize?${new URLSearchParams(params)}`)}`);
  }
  const resolved = await resolveAuthorizeRequest(params, origin);
  if (resolved.kind === "fatal") redirect(`/oauth/authorize?${new URLSearchParams(params)}`);
  if (resolved.kind === "redirect_error") {
    redirect(clientRedirect(resolved.redirectUri, { error: resolved.error, error_description: resolved.description, state: resolved.state, iss: origin }));
  }
  const { request } = resolved;
  if (formData.get("decision") !== "allow") {
    redirect(clientRedirect(request.redirectUri, { error: "access_denied", error_description: "The user declined.", state: request.state, iss: origin }));
  }
  const code = await issueAuthorizationCode(userId, request);
  redirect(clientRedirect(request.redirectUri, { code, state: request.state, iss: origin }));
}
