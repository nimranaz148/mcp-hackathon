-- Better Auth schema for Cloudflare D1 (SQLite), generated from the installed
-- better-auth 1.7.29 with the jwt, mcp (OAuth provider) and organization plugins.
-- Applied by `wrangler d1 migrations apply`.

create table if not exists "user" (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" integer not null default 0,
  "image" text,
  "createdAt" integer not null,
  "updatedAt" integer not null
);

create table if not exists "session" (
  "id" text not null primary key,
  "expiresAt" integer not null,
  "token" text not null unique,
  "createdAt" integer not null,
  "updatedAt" integer not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references "user" ("id") on delete cascade,
  "activeOrganizationId" text
);

create table if not exists "account" (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references "user" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" integer,
  "refreshTokenExpiresAt" integer,
  "scope" text,
  "password" text,
  "createdAt" integer not null,
  "updatedAt" integer not null
);

create table if not exists "verification" (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" integer not null,
  "createdAt" integer not null,
  "updatedAt" integer not null
);

create table if not exists "jwks" (
  "id" text not null primary key,
  "publicKey" text not null,
  "privateKey" text not null,
  "createdAt" integer not null,
  "expiresAt" integer,
  "alg" text,
  "crv" text
);

create table if not exists "oauthClient" (
  "id" text not null primary key,
  "clientId" text not null unique,
  "clientSecret" text,
  "clientDiscoveryId" text,
  "disabled" integer default 0,
  "skipConsent" integer,
  "enableEndSession" integer,
  "subjectType" text,
  "scopes" text,
  "clientCredentialsScopes" text default '',
  "userId" text references "user" ("id") on delete no action,
  "createdAt" integer,
  "updatedAt" integer,
  "name" text,
  "uri" text,
  "icon" text,
  "contacts" text,
  "tos" text,
  "policy" text,
  "softwareId" text,
  "softwareVersion" text,
  "softwareStatement" text,
  "redirectUris" text not null,
  "postLogoutRedirectUris" text,
  "backchannelLogoutUri" text,
  "backchannelLogoutSessionRequired" integer,
  "tokenEndpointAuthMethod" text,
  "applicationType" text,
  "jwks" text,
  "jwksUri" text,
  "grantTypes" text,
  "responseTypes" text,
  "requirePKCE" integer,
  "dpopBoundAccessTokens" integer default 0,
  "referenceId" text,
  "metadata" text
);

create table if not exists "oauthResource" (
  "id" text not null primary key,
  "identifier" text not null unique,
  "name" text not null,
  "accessTokenTtl" integer,
  "refreshTokenTtl" integer,
  "signingAlgorithm" text,
  "signingKeyId" text,
  "allowedScopes" text,
  "customClaims" text,
  "dpopBoundAccessTokensRequired" integer default 0,
  "disabled" integer default 0,
  "createdAt" integer,
  "updatedAt" integer,
  "policyVersion" integer default 1,
  "metadata" text
);

create table if not exists "oauthClientResource" (
  "id" text not null primary key,
  "clientId" text not null references "oauthClient" ("clientId") on delete cascade,
  "resourceId" text not null references "oauthResource" ("identifier") on delete cascade,
  "metadata" text,
  "createdAt" integer
);
create unique index if not exists "oauthClientResource_clientId_resourceId_uidx" on "oauthClientResource" ("clientId", "resourceId");

create table if not exists "oauthRefreshToken" (
  "id" text not null primary key,
  "token" text not null unique,
  "clientId" text not null references "oauthClient" ("clientId") on delete no action,
  "sessionId" text references "session" ("id") on delete set null,
  "userId" text not null references "user" ("id") on delete no action,
  "referenceId" text,
  "authorizationCodeId" text,
  "resources" text,
  "requestedUserInfoClaims" text,
  "expiresAt" integer,
  "createdAt" integer,
  "revoked" integer,
  "rotatedAt" integer,
  "rotationReplayResponse" text,
  "rotationReplayExpiresAt" integer,
  "authTime" integer,
  "confirmation" text,
  "scopes" text not null
);

create table if not exists "oauthAccessToken" (
  "id" text not null primary key,
  "token" text unique,
  "clientId" text not null references "oauthClient" ("clientId") on delete no action,
  "sessionId" text references "session" ("id") on delete set null,
  "userId" text references "user" ("id") on delete no action,
  "referenceId" text,
  "authorizationCodeId" text,
  "resources" text,
  "requestedUserInfoClaims" text,
  "refreshId" text references "oauthRefreshToken" ("id") on delete no action,
  "expiresAt" integer,
  "createdAt" integer,
  "revoked" integer,
  "confirmation" text,
  "scopes" text not null
);

create table if not exists "oauthConsent" (
  "id" text not null primary key,
  "clientId" text not null references "oauthClient" ("clientId") on delete no action,
  "userId" text references "user" ("id") on delete no action,
  "referenceId" text,
  "resources" text,
  "requestedUserInfoClaims" text,
  "scopes" text not null,
  "createdAt" integer,
  "updatedAt" integer
);

create table if not exists "oauthClientAssertion" (
  "id" text not null primary key,
  "expiresAt" integer not null
);

create table if not exists "organization" (
  "id" text not null primary key,
  "name" text not null,
  "slug" text not null unique,
  "logo" text,
  "createdAt" integer not null,
  "metadata" text
);

create table if not exists "member" (
  "id" text not null primary key,
  "organizationId" text not null references "organization" ("id") on delete no action,
  "userId" text not null references "user" ("id") on delete no action,
  "role" text not null default 'member',
  "createdAt" integer not null
);

create table if not exists "invitation" (
  "id" text not null primary key,
  "organizationId" text not null references "organization" ("id") on delete no action,
  "email" text not null,
  "role" text,
  "status" text not null default 'pending',
  "expiresAt" integer not null,
  "createdAt" integer not null,
  "inviterId" text not null references "user" ("id") on delete no action
);
