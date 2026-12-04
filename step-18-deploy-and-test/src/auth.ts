import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { organization } from "better-auth/plugins/organization";

/**
 * Better Auth: the OAuth server that Claude and ChatGPT sign users in with.
 *
 * This server is both the authorization server (it issues tokens) and the
 * resource server (it checks them on /mcp). `mcp()` from @better-auth/mcp is
 * the OAuth 2.1 provider configured for MCP: it serves the discovery documents,
 * the authorize and token endpoints, and the RFC 9728 protected-resource
 * metadata a client looks for after its first 401.
 *
 * D1 is used for auth data only (users, sessions, OAuth clients, organizations),
 * as the bootcamp's stack requires. Business data moves to Neon in step 5.
 */

/** The bindings and variables this file needs, taken from the Worker's Env. */
export type AuthEnv = Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">;

/**
 * Builds the auth instance for one request.
 *
 * Better Auth is created per request, not at module level, because the D1
 * binding is only available per request in Workers. It keeps no state in
 * memory: users, sessions and OAuth records are all in D1.
 */
export function createAuth(env: AuthEnv) {
  // Trailing slashes break the issuer/audience comparison in discovery and in
  // token verification, so the public URL is normalised once, here.
  const baseURL = env.BETTER_AUTH_URL.replace(/\/+$/, "");

  return betterAuth({
    appName: "Stockroom notes",
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,

    // Email and password is the simplest sign-in that works in every client:
    // the OAuth pages are ours, so we render one small form rather than depend
    // on a third-party identity provider.
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      // Signing up signs you in, so the authorization flow continues at once.
      autoSignIn: true,
    },

    // The OAuth provider looks sessions up in the database, not in the cookie
    // cache. Without this the plugin fails at startup.
    session: { storeSessionInDatabase: true },

    plugins: [
      // The JWT plugin owns the signing key behind every access token and
      // publishes the JWKS endpoint that the resource server verifies against.
      // Its own /token route and set-auth-jwt header are disabled: session JWTs
      // share that key, and only /oauth2/token should mint access tokens.
      jwt({ disableSettingJwtHeader: true }),

      // The OAuth 2.1 provider, bound to this server's /mcp resource. Tokens are
      // issued for this exact URL, and a token minted for anything else is
      // rejected by the resource server.
      mcp({
        resource: `${baseURL}/mcp`,
        // Pages we host ourselves (see src/pages.ts). The authorize endpoint
        // redirects here when the user has no session, or must approve a client.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // The 2026-07-28 spec prefers Client ID Metadata Documents, but their
        // fetch transport must resolve DNS once and pin each connection, which
        // a Worker cannot do. Dynamic Client Registration is deprecated in the
        // spec yet still allowed, and it is what Claude and ChatGPT fall back
        // to, so it stays enabled. See NOTES.md.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // The MCP resource is added to every registered client, so a client
        // that does not send a `resource` parameter still gets a token that
        // names this server, never a generic one.
        clientRegistrationDefaultApplicationType: "infer",
        // ChatGPT asks for every OIDC scope the server advertises, and it reads
        // that list from the authorization-server metadata (`email` included).
        // A scope missing here is refused at registration with
        // `invalid_scope`, which the client shows as "the server denied access",
        // so the whole advertised set is allowed.
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access"],
        // Put the company on the token. The consent reference is empty in this
        // step (one company per user), so the claim comes from the user's
        // membership row instead. Tools still re-check the membership on every
        // request before using it.
        customAccessTokenClaims: async ({ user }) => {
          if (!user) return {};
          const membership = await env.AUTH_DB.prepare(
            "select organizationId from member where userId = ? order by createdAt asc limit 1",
          )
            .bind(user.id)
            .first<{ organizationId: string }>();

          return membership ? { org_id: membership.organizationId } : {};
        },
      }),

      // Companies and roles. Every user belongs to a company (a tenant) with a
      // role, and this plugin supplies the organization, member and invitation
      // tables the rest of the server reads.
      organization(),
    ],

    databaseHooks: {
      user: {
        create: {
          // A new user joins the companies that invited them (invite_member). A
          // person nobody invited gets a personal company, so every person has a
          // tenant from the first request.
          //
          // Known gap, see TENANCY.md: an invitation is matched by email, and
          // this server does not verify email addresses. A production server
          // must require a verified email before honouring an invitation.
          after: async (user) => {
            const joined = await acceptPendingInvitations(env, user.id, user.email);
            if (joined === 0) {
              await createPersonalCompany(env, user.id, user.name || user.email);
            }
          },
        },
      },
    },
  });
}

/** The type of the auth instance, so helpers can take it as a parameter. */
export type Auth = ReturnType<typeof createAuth>;

/**
 * Turns every live, pending invitation for this email into a membership row and
 * returns how many companies the user joined. Raw SQL for the same reason as
 * createPersonalCompany: the plugin's accept endpoint needs a session.
 */
export async function acceptPendingInvitations(env: AuthEnv, userId: string, email: string): Promise<number> {
  const now = Date.now();
  const { results } = await env.AUTH_DB.prepare(
    "select id, organizationId, role from invitation where lower(email) = ? and status = 'pending' and expiresAt > ?",
  )
    .bind(email.trim().toLowerCase(), now)
    .all<{ id: string; organizationId: string; role: string | null }>();

  if (results.length === 0) return 0;

  await env.AUTH_DB.batch(
    results.flatMap((invite) => [
      env.AUTH_DB.prepare(
        "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), invite.organizationId, userId, invite.role === "admin" ? "admin" : "member", now),
      env.AUTH_DB.prepare("update invitation set status = 'accepted' where id = ?").bind(invite.id),
    ]),
  );
  return results.length;
}

/**
 * Creates the company a new user starts in, and their membership row.
 *
 * Raw SQL, not the organization plugin's API: this runs inside a user-create
 * hook, where the plugin's endpoints (which need a session) are not available.
 * The role is `admin` because the person who creates a company owns it; our
 * tenant module treats `owner`, `admin` and `member` and anything else as an
 * admin-or-member decision, never trusting the session for it.
 */
async function createPersonalCompany(env: AuthEnv, userId: string, displayName: string): Promise<void> {
  const orgId = crypto.randomUUID();
  const now = Date.now();
  const name = `${displayName}'s company`;
  // Slugs are unique, and two people can share a name, so the id keeps it distinct.
  const slug = `personal-${userId.slice(0, 8)}-${orgId.slice(0, 4)}`;

  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      "insert into organization (id, name, slug, createdAt) values (?, ?, ?, ?)",
    ).bind(orgId, name, slug, now),
    env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), orgId, userId, "admin", now),
  ]);
}
