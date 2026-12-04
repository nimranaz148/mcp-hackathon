import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// The test D1 database starts empty: create the Better Auth tables (migrations/*.sql) first.
// TEST_MIGRATIONS is passed in by vitest.config.ts.
const migrations = (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS;
await applyD1Migrations(env.AUTH_DB, migrations);