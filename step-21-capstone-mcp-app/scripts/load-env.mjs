import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Shared helper for the scripts that run on your machine (not in the Worker).
 *
 * They read the Neon connection string from the environment first, then from
 * `.dev.vars`, the same file `npm run dev` uses. `.dev.vars` is gitignored, which
 * is why the connection string is never in the repo.
 */
export async function databaseUrl(stepRoot) {
  if (process.env.NEON_DATABASE_URL) return process.env.NEON_DATABASE_URL;

  try {
    const text = await readFile(path.join(stepRoot, ".dev.vars"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match) continue;
      const value = match[2].replace(/^['"]|['"]$/g, "");
      if (match[1] === "NEON_DATABASE_URL" && value.length > 0) return value;
    }
  } catch {
    // No .dev.vars: fall through to the error below, which says what to do.
  }

  throw new Error(
    "No NEON_DATABASE_URL found. Add this line to .dev.vars in the step folder:\n" +
      '  NEON_DATABASE_URL="postgresql://...neon.tech/neondb?sslmode=require"\n' +
      "or export it in your shell before running the script.",
  );
}

/**
 * Opens a Postgres connection for the scripts.
 *
 * The Worker uses the HTTP driver (no socket to keep open). A script on your
 * machine can afford a real connection, and a real connection can send a whole
 * SQL file in one round trip and wrap it in a transaction, which is what a
 * migration needs.
 */
export async function connect(databaseUrl) {
  const { Pool, neonConfig } = await import("@neondatabase/serverless");

  // Node 22+ ships a global WebSocket, so the driver needs no extra package here.
  if (!neonConfig.webSocketConstructor && globalThis.WebSocket) {
    neonConfig.webSocketConstructor = globalThis.WebSocket;
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  return { client, close: () => client.release() };
}

/** Reads KEY=value lines from .dev.vars (for the scripts that need more than the database URL). */
export async function devVars(stepRoot) {
  const values = {};
  try {
    for (const line of (await readFile(path.join(stepRoot, ".dev.vars"), "utf8")).split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
  } catch {
    // No .dev.vars: the process environment is used.
  }
  return values;
}