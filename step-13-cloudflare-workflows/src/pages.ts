import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";

/**
 * The two pages the OAuth flow hands the browser to.
 *
 * MCP clients do not host a sign-in screen for your server: when the authorize
 * endpoint needs a person, it redirects to the `loginPage` and `consentPage` we
 * configured in auth.ts. These are deliberately plain server-rendered forms, so
 * the step stays about OAuth rather than about front-end code.
 *
 * Each page receives the original authorization request as a *signed* query
 * (`oauth_query`). We pass it back unchanged: Better Auth verifies the signature,
 * so nobody can swap the client or redirect URI while the user is on our page.
 */

/** Escapes text before it goes into HTML, because client names are untrusted. */
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** The shared page shell: no scripts, no external assets, respects dark mode. */
function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>
    <style>
      :root { color-scheme: light dark; }
      body { font-family: system-ui, sans-serif; margin: 0; padding: 3rem 1.25rem; display: grid; place-content: start center; min-height: 100vh; }
      main { width: 100%; max-width: 26rem; }
      h1 { font-size: 1.4rem; margin: 0 0 0.5rem; }
      p, label { line-height: 1.5; }
      label { display: block; margin: 1rem 0 0.25rem; font-weight: 600; }
      input { width: 100%; box-sizing: border-box; padding: 0.6rem; font: inherit; border: 1px solid #8888; border-radius: 0.4rem; }
      button { margin-top: 1.25rem; padding: 0.65rem 1rem; font: inherit; font-weight: 600; border: 0; border-radius: 0.4rem; background: #2563eb; color: white; cursor: pointer; }
      button.secondary { background: #6b7280; }
      .error { color: #b91c1c; font-weight: 600; }
      .muted { color: #6b7280; font-size: 0.9rem; }
      .actions { display: flex; gap: 0.75rem; flex-wrap: wrap; }
      code { font-size: 0.9em; }
    </style>
  </head>
  <body><main>${body}</main></body>
</html>`;
}

/**
 * Rebuilds the signed authorization query from the page URL.
 *
 * The authorize endpoint sends the browser here with the original parameters
 * plus a `sig` and the `ba_param` list of what it signed; there is no single
 * `oauth_query` parameter. These are the same parameters the docs' consent
 * helper keeps, and Better Auth verifies the signature when we send them back.
 */
function signedOAuthQuery(request: Request): string {
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  return new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
}

/** The sign-in form. The signed OAuth query rides along in a hidden field. */
export function renderSignInPage(request: Request, error?: string): Response {
  const oauthQuery = signedOAuthQuery(request);

  const body = `
    <h1>Sign in to Stockroom notes</h1>
    <p class="muted">Use the email and password for this server. Each account has its own notes; nobody else can see them.</p>
    ${error === undefined ? "" : `<p class="error">${escapeHtml(error)}</p>`}
    <form method="post" action="/sign-in">
      <input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}" />
      <label for="name">Your name</label>
      <input id="name" name="name" autocomplete="name" maxlength="80" />
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username" required maxlength="200" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="200" />
      <div class="actions">
        <button type="submit" name="mode" value="signin">Sign in</button>
        <button type="submit" name="mode" value="signup" class="secondary">Create account</button>
      </div>
    </form>
    <p class="muted">New here? Fill every field and choose <strong>Create account</strong>, which also signs you in.</p>
  `;

  return new Response(layout("Sign in · Stockroom notes", body), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/**
 * Handles the sign-in form.
 *
 * The signed OAuth query goes into the request body, which is how Better Auth
 * knows to continue the authorization flow once a session exists. The session
 * cookie it sets is copied onto our redirect, so the next page is signed in.
 */
export async function handleSignIn(request: Request, auth: Auth): Promise<Response> {
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  const name = String(form.get("name") ?? "").trim();
  const mode = String(form.get("mode") ?? "signin");
  const oauthQuery = String(form.get("oauth_query") ?? "");

  if (email === "" || password === "") {
    return renderSignInPage(request, "Email and password are both required.");
  }

  const trimmingName = mode === "signup" && name === "";
  if (trimmingName) {
    return renderSignInPage(request, "Please add your name when creating an account.");
  }

  const oauthPart = oauthQuery === "" ? {} : { oauth_query: oauthQuery };

  const authResponse =
    mode === "signup"
      ? await auth.api.signUpEmail({
          body: { email, password, name, ...oauthPart },
          headers: request.headers,
          asResponse: true,
        })
      : await auth.api.signInEmail({
          body: { email, password, ...oauthPart },
          headers: request.headers,
          asResponse: true,
        });

  const setCookies = authResponse.headers.getSetCookie();

  if (!authResponse.ok) {
    const problem = (await authResponse.json().catch(() => ({}))) as Record<string, unknown>;
    const message =
      typeof problem.message === "string"
        ? problem.message
        : mode === "signup"
          ? "That account could not be created. Try a different email, or sign in instead."
          : "That email and password did not match.";

    return renderSignInPage(request, message);
  }

  const payload = (await authResponse.json().catch(() => ({}))) as { url?: unknown };

  // The plugin continues the authorization request itself and returns where to
  // go next (usually the consent page). Without a signed query there is nothing
  // to continue, so the person is simply signed in.
  if (typeof payload.url === "string") {
    return redirect(payload.url, setCookies);
  }

  return new Response(
    layout(
      "Signed in · Stockroom notes",
      `<h1>You are signed in</h1>
       <p>This page was opened without an authorization request, so there is nothing to continue. Add <code>/mcp</code> as a connector in Claude or ChatGPT to use the server.</p>`,
    ),
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/**
 * Reads and verifies the signed authorization query on the consent page.
 *
 * Only the signed parameters are kept, so our own query parameters can never
 * break the signature. A null result means the query was changed or has expired.
 */
async function verifiedConsentQuery(request: Request, auth: Auth): Promise<URLSearchParams | null> {
  const query = signedOAuthQuery(request);
  const { secret } = await auth.$context;

  if (!(await verifyOAuthQueryParams(query, secret))) return null;

  return new URLSearchParams(query);
}

/** Shows which client is asking, what it wants, and where the answer goes. */
export async function renderConsentPage(request: Request, auth: Auth): Promise<Response> {
  const query = await verifiedConsentQuery(request, auth);
  if (query === null) {
    return errorPage(
      "This sign-in link is not valid",
      "The authorization request was changed or has expired. Close this window and connect the server again from Claude or ChatGPT.",
    );
  }

  const clientId = query.get("client_id") ?? "";
  let clientName = "An application";
  let redirectUri = query.get("redirect_uri") ?? "";

  try {
    // A 401 here means the session cookie is missing: the user reached the
    // consent page without signing in, so send them back to the form.
    const client = await auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: request.headers,
    });
    clientName = client.client_name ?? clientName;
  } catch {
    return renderSignInPage(request, "Please sign in again to continue.");
  }

  const scope = (query.get("scope") ?? "").split(" ").filter(Boolean);
  const destination = hostOf(redirectUri);

  const body = `
    <h1>Connect ${escapeHtml(clientName)}</h1>
    <p><strong>${escapeHtml(clientName)}</strong> is asking to use <strong>Stockroom notes</strong> with your account.</p>
    <p class="muted">It will be able to read and change the notes that belong to you. Other people's notes stay private.</p>
    ${destination === "" ? "" : `<p class="muted">Your answer goes back to <code>${escapeHtml(destination)}</code>.</p>`}
    ${scope.length === 0 ? "" : `<p class="muted">Requested scopes: <code>${escapeHtml(scope.join(" "))}</code></p>`}
    <form method="post" action="/consent">
      <input type="hidden" name="oauth_query" value="${escapeHtml(query.toString())}" />
      <div class="actions">
        <button type="submit" name="accept" value="yes">Allow</button>
        <button type="submit" name="accept" value="no" class="secondary">Deny</button>
      </div>
    </form>
  `;

  return new Response(layout("Connect · Stockroom notes", body), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/** Records the user's answer and sends the browser back to the client. */
export async function handleConsent(request: Request, auth: Auth): Promise<Response> {
  const form = await request.formData();
  const accept = String(form.get("accept") ?? "") === "yes";
  const oauthQuery = String(form.get("oauth_query") ?? "");

  if (oauthQuery === "") {
    return errorPage("This sign-in link is not valid", "No authorization request was found. Connect the server again.");
  }

  const consentResponse = await auth.api.oauth2Consent({
    body: { accept, oauth_query: oauthQuery },
    headers: request.headers,
    asResponse: true,
  });

  if (!consentResponse.ok) {
    return errorPage(
      "That answer could not be recorded",
      "The authorization request may have expired. Close this window and connect the server again.",
    );
  }

  const payload = (await consentResponse.json().catch(() => ({}))) as { url?: unknown };
  if (typeof payload.url !== "string") {
    return errorPage("Nothing to return to", "The client that started this request is no longer available.");
  }

  return redirect(payload.url, consentResponse.headers.getSetCookie());
}

/** A 303 with the auth server's cookies copied over, so the session survives. */
function redirect(location: string, setCookies: string[]): Response {
  const headers = new Headers({ location });
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/** The host of a redirect URI, or the whole URI for a native app's private scheme. */
function hostOf(uri: string): string {
  try {
    const url = new URL(uri);
    return url.host === "" ? uri : url.host;
  } catch {
    return "";
  }
}

/** A plain error page, used when a signed query is missing or expired. */
function errorPage(title: string, message: string): Response {
  return new Response(
    layout(
      `${title} · Stockroom notes`,
      `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`,
    ),
    { status: 400, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
