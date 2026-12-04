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
        miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});