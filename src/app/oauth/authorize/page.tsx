import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { PRODUCT_NAME } from "@/lib/brand";
import { clientRedirect, resolveAuthorizeRequest } from "@/lib/oauth/authorize";
import type { ConnectorScope } from "@/lib/types";
import { appOrigin } from "@/mcp/http/config";
import { decideAuthorization } from "./actions";
import { pickAuthorizeParams } from "./params";

// The one-time consent screen Muse opens when the user clicks "Connect" on the Inroad connector.
// After "Allow", Muse refreshes its access on its own; the user is not asked again until they disconnect.

export const metadata: Metadata = { title: "Connect Muse" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const READ_ITEMS = ["See your matched jobs, warm paths and campaign rules."];
const WRITE_ITEMS = [
  "Prepare applications and send your resume and answers to jobs your approved campaign covers, without asking you each time.",
  "Draft outreach and propose campaign changes. Outreach is never sent for you, and rule changes still need your yes.",
];

function permissionsFor(scope: ConnectorScope): string[] {
  return scope === "write" ? [...READ_ITEMS, ...WRITE_ITEMS] : READ_ITEMS;
}

function ErrorCard({ message }: { message: string }) {
  return (
    <main className="signin">
      <div className="signin-brand">{PRODUCT_NAME}</div>
      <div className="signin-card" role="alert">
        <h1>Can&apos;t connect</h1>
        <p className="consent-copy">{message}</p>
      </div>
    </main>
  );
}

export default async function AuthorizePage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const params = pickAuthorizeParams((name) => query[name]);
  const origin = appOrigin();
  const resolved = await resolveAuthorizeRequest(params, origin);
  if (resolved.kind === "fatal") return <ErrorCard message={resolved.message} />;
  if (resolved.kind === "redirect_error") {
    redirect(clientRedirect(resolved.redirectUri, { error: resolved.error, error_description: resolved.description, state: resolved.state, iss: origin }));
  }

  const session = await auth();
  if (!session?.user?.id) redirect(`/signin?callbackUrl=${encodeURIComponent(`/oauth/authorize?${new URLSearchParams(params)}`)}`);

  const { client, scope, trusted } = resolved.request;
  const returnHost = new URL(resolved.request.redirectUri).host;
  // A client's name is self-declared at registration, so an untrusted one is named by where it sends you.
  const appName = trusted ? client.name : returnHost;
  return (
    <main className="signin">
      <div className="signin-brand">{PRODUCT_NAME}</div>
      <div className="signin-card">
        <h1>Connect {appName} to {PRODUCT_NAME}</h1>
        {trusted ? null : (
          <p className="consent-warning" role="note">
            {PRODUCT_NAME} hasn&apos;t verified this app (it calls itself “{client.name}”), so it can only read. Allow only if you
            started this from an app you trust.
          </p>
        )}
        <p className="consent-copy">
          Signed in as <strong>{session.user.email}</strong>. Allow once and {appName} can use {PRODUCT_NAME} for you from now on:
        </p>
        <ul className="consent-list">
          {permissionsFor(scope).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="consent-copy consent-muted">
          Only inside the campaign you approved. Disconnect any time in Settings → Connect Muse. You&apos;ll return to {returnHost}.
        </p>
        <form action={decideAuthorization} className="consent-actions">
          {Object.entries(params).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <button type="submit" name="decision" value="allow" className="signin-primary">
            Allow
          </button>
          <button type="submit" name="decision" value="deny" className="signin-provider">
            Cancel
          </button>
        </form>
      </div>
    </main>
  );
}
