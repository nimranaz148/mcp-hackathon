import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (Miniflare), so the Worker behaves the same as
// it does on Cloudflare. The auth tables are created in the test D1 database before every
// test file (see the apply-migrations setup file), because a fresh test database is empty.
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(process.cwd(), "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // The Workers AI binding is always "remote", which needs a Cloudflare API token. The tests
        // never call the real model (they use the deterministic test embedder), so stay local.
        remoteBindings: false,
        miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
      }),
    ],
    test: { setupFiles: ["./tests/apply-migrations.ts"] },
  };
});