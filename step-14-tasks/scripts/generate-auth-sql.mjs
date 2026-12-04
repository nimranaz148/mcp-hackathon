// One-off helper: turns Better Auth's plugin schemas (core + jwt + mcp + organization)
// into D1 (SQLite) DDL, because the Better Auth CLI published for this version does
// not know the new @better-auth/mcp plugin yet. Run with:
//   node scripts/generate-auth-sql.mjs > migrations/0001_auth.sql
import { getSchema } from "better-auth/db";
import { organization } from "better-auth/plugins/organization";
import { jwt } from "better-auth/plugins/jwt";
import { mcp } from "@better-auth/mcp";

const options = {
  baseURL: "https://example.com/api/auth",
  secret: "x".repeat(32),
  emailAndPassword: { enabled: true },
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      resource: "https://example.com/mcp",
      loginPage: "/sign-in",
      consentPage: "/consent",
    }),
    organization(),
  ],
};

const schema = getSchema(options);
// SQLite (D1) stores what the adapter writes: booleans as 0/1 and dates as epoch
// milliseconds, so those columns are integer, not the declared date type.
const sqlType = (field) => {
  switch (field.type) {
    case "number":
    case "boolean":
    case "date":
      return "integer";
    case "json":
      return "text";
    default:
      return "text";
  }
};

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

const lines = [
  "-- Better Auth schema for Cloudflare D1 (SQLite), generated from the installed",
  "-- better-auth 1.7.29 with the jwt, mcp (OAuth provider) and organization plugins.",
  "-- Applied by `wrangler d1 migrations apply`.",
  "",
];

for (const [tableName, table] of Object.entries(schema).sort((a, b) => a[1].order - b[1].order)) {
  // Better Auth adds `id` to every table implicitly, so it is not in `fields`.
  const columns = table.fields.id ? [] : ['  "id" text not null primary key'];

  for (const [fieldName, field] of Object.entries(table.fields)) {
    const column = field.fieldName ?? fieldName;
    let definition = `  ${quote(column)} ${sqlType(field)}`;

    if (field.required) definition += " not null";
    if (field.unique) definition += " unique";
    if (fieldName === "id" || column === "id") definition += " primary key";
    if (field.references) {
      const onDelete = field.references.onDelete ?? "no action";
      definition += ` references ${quote(field.references.model)} (${quote(field.references.field)}) on delete ${onDelete}`;
    }
    // Function defaults (for example `() => new Date()`) are applied by Better
    // Auth in JavaScript, not by the database, so they are left out here.
    if (field.defaultValue !== undefined && typeof field.defaultValue !== "function") {
      const value = field.defaultValue;
      const literal =
        typeof value === "boolean"
          ? value
            ? 1
            : 0
          : typeof value === "number"
            ? String(value)
            : `'${String(value).replaceAll("'", "''")}'`;
      definition += ` default ${literal}`;
    }

    columns.push(definition);
  }

  lines.push(`create table if not exists ${quote(tableName)} (`, columns.join(",\n"), ");");

  for (const index of table.indexes ?? []) {
    const name = index.name ?? `${tableName}_${index.columns.join("_")}_idx`;
    const unique = index.unique ? "unique " : "";
    lines.push(
      `create ${unique}index if not exists ${quote(name)} on ${quote(tableName)} (${index.columns.map(quote).join(", ")});`,
    );
  }
  lines.push("");
}

process.stdout.write(lines.join("\n"));
