import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, databaseUrl } from "./load-env.mjs";

/**
 * Applies db/migrations/*.sql, in order, once each.
 *
 * Which files have run is recorded in the table `public.schema_migrations`, so a
 * migration never runs twice: a numbered file changes the schema once, and every
 * database that runs the list ends up the same shape. Editing a file that has
 * already run does nothing on the next run, which is why a change is a NEW file
 * with the next number, never an edit to an old one.
 *
 * Each file runs inside a transaction: if one statement fails, that file is rolled
 * back and nothing is recorded, so you fix the SQL and run the command again.
 *
 *   npm run db:migrate            # apply everything not yet applied
 *   npm run db:migrate -- --list  # show what would run, change nothing
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(stepRoot, "db", "migrations");
const listOnly = process.argv.includes("--list");

const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();

if (files.length === 0) {
  console.log(`No .sql files in ${migrationsDir}`);
  process.exit(1);
}

const { client, close } = await connect(await databaseUrl(stepRoot));

try {
  await client.query(`
    create table if not exists public.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    )`);

  const { rows } = await client.query("select name from public.schema_migrations");
  const applied = new Set(rows.map((row) => row.name));
  const pending = files.filter((name) => !applied.has(name));

  if (listOnly) {
    console.log(pending.length === 0 ? "Nothing pending." : `Pending:\n  ${pending.join("\n  ")}`);
  } else if (pending.length === 0) {
    console.log("Nothing to apply: every migration has already run on this database.");
  } else {
    for (const name of pending) {
      const sql = await readFile(path.join(migrationsDir, name), "utf8");

      // One transaction per file: all of it lands, or none of it does.
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into public.schema_migrations (name) values ($1)", [name]);
        await client.query("commit");
        console.log(`applied  ${name}`);
      } catch (error) {
        await client.query("rollback");
        console.error(`failed   ${name}`);
        throw error;
      }
    }
    console.log(`\n${pending.length} migration(s) applied.`);
  }
} finally {
  close();
}
