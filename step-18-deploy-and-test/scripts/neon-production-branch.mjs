import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Makes the PRODUCTION Neon branch for you, through Neon's API, and writes the two connection
 * strings step 18's setup script needs into .dev.vars. Nothing secret is printed.
 *
 *   node scripts/neon-production-branch.mjs
 *
 * Before: in the Neon console make an API key (Account settings -> API keys -> Create) and add
 * this line to .dev.vars in this folder (the file is gitignored):
 *
 *   NEON_API_KEY="napi_..."
 *
 * It then (1) finds your Neon project (or uses NEON_PROJECT_ID if you set it), (2) creates a
 * branch called `step-18-production` from the default branch (it reuses it if it already exists),
 * (3) reads the owner role and the stockroom_app role, and (4) writes
 *   NEON_DATABASE_URL_PRODUCTION      (owner role, for migrations)
 *   NEON_CONNECTOR_URL_PRODUCTION     (stockroom_app role, for the Worker)
 * into .dev.vars. A branch starts as a copy of its parent, so production begins with the same
 * tables and roles as staging; the data you add afterwards is separate.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const devVarsPath = path.join(root, ".dev.vars");
const API = "https://console.neon.tech/api/v2";
const CONNECTOR_ROLE = "stockroom_app";

function readDevVars() {
  return existsSync(devVarsPath) ? readFileSync(devVarsPath, "utf8") : "";
}
function getVar(text, name) {
  if (process.env[name]) return process.env[name];
  const m = new RegExp(`^\\s*${name}\\s*=\\s*["']?([^"'\\r\\n]+)["']?\\s*$`, "m").exec(text);
  return m?.[1];
}
function setVar(text, name, value) {
  const line = `${name}="${value}"`;
  const re = new RegExp(`^\\s*${name}\\s*=.*$`, "m");
  return re.test(text) ? text.replace(re, line) : `${text.replace(/\s*$/, "")}\n${line}\n`;
}

// A branch of its own for step 18 production. (A branch just called "production" may already be in use by an earlier step
// or by staging, and production must not share a database with them.) Override with NEON_BRANCH in .dev.vars.
const vars = readDevVars();
const BRANCH = getVar(vars, "NEON_BRANCH") ?? "step-18-production";
const key = getVar(vars, "NEON_API_KEY");
if (!key) {
  console.error('NEON_API_KEY is not set. Create a key in the Neon console (Account settings -> API keys) and add this line to .dev.vars:\n  NEON_API_KEY="napi_..."');
  process.exit(1);
}

async function neon(method, endpoint, body) {
  const response = await fetch(`${API}${endpoint}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!response.ok) {
    const error = new Error(`Neon ${method} ${endpoint}: ${response.status} ${json.message ?? text.slice(0, 120)}`);
    error.status = response.status;
    throw error;
  }
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. The project
let projectId = getVar(vars, "NEON_PROJECT_ID");
if (!projectId) {
  const { projects } = await neon("GET", "/projects");
  if (projects.length === 0) {
    console.error("No Neon project found for this API key.");
    process.exit(1);
  }
  if (projects.length > 1) {
    console.error("More than one Neon project found. Add NEON_PROJECT_ID=\"<id>\" to .dev.vars. Projects:\n" + projects.map((p) => `  ${p.id}  ${p.name}`).join("\n"));
    process.exit(1);
  }
  projectId = projects[0].id;
  console.log(`Project: ${projects[0].name} (${projectId})`);
}

// 2. The branch
const { branches } = await neon("GET", `/projects/${projectId}/branches`);
let branch = branches.find((b) => b.name === BRANCH);
if (branch) {
  console.log(`Branch "${BRANCH}" already exists (${branch.id}), reusing it.`);
} else {
  const parent = branches.find((b) => b.default || b.primary) ?? branches[0];
  console.log(`Creating branch "${BRANCH}" from "${parent.name}"...`);
  const created = await neon("POST", `/projects/${projectId}/branches`, {
    branch: { name: BRANCH, parent_id: parent.id },
    endpoints: [{ type: "read_write" }],
  });
  branch = created.branch;
}
const branchId = branch.id;

// 3. The endpoint host (wait for it to exist)
let host;
for (let i = 0; i < 30 && !host; i++) {
  const { endpoints } = await neon("GET", `/projects/${projectId}/branches/${branchId}/endpoints`);
  host = endpoints.find((e) => e.type === "read_write")?.host;
  if (!host) await sleep(2000);
}
if (!host) {
  console.error("The production branch has no read-write endpoint yet. Wait a minute and run this again.");
  process.exit(1);
}

// 4. The database and the two roles
const { databases } = await neon("GET", `/projects/${projectId}/branches/${branchId}/databases`);
const database = databases.find((d) => d.name === "neondb") ?? databases[0];
if (!database) {
  console.error("No database found on the production branch.");
  process.exit(1);
}
const owner = database.owner_name;
const { roles } = await neon("GET", `/projects/${projectId}/branches/${branchId}/roles`);
if (!roles.some((r) => r.name === CONNECTOR_ROLE)) {
  console.error(`The role "${CONNECTOR_ROLE}" does not exist on the production branch. It is created in step 6 on the parent branch; the new branch should have copied it.`);
  process.exit(1);
}

async function password(role) {
  for (let i = 0; i < 20; i++) {
    try {
      return (await neon("GET", `/projects/${projectId}/branches/${branchId}/roles/${encodeURIComponent(role)}/reveal_password`)).password;
    } catch (error) {
      if (error.status === 423 || error.status === 404) {
        await sleep(3000); // the branch is still being prepared
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Could not read the password for role ${role}.`);
}
const uri = (role, pass) => `postgresql://${encodeURIComponent(role)}:${encodeURIComponent(pass)}@${host}/${database.name}?sslmode=require`;

let next = readDevVars();
next = setVar(next, "NEON_DATABASE_URL_PRODUCTION", uri(owner, await password(owner)));
next = setVar(next, "NEON_CONNECTOR_URL_PRODUCTION", uri(CONNECTOR_ROLE, await password(CONNECTOR_ROLE)));
writeFileSync(devVarsPath, next);

console.log(`\nDone. On branch "${BRANCH}" (${branchId}), host ${host}, database ${database.name}.`);
console.log(`Owner role: ${owner}. Connector role: ${CONNECTOR_ROLE}.`);
console.log("Wrote NEON_DATABASE_URL_PRODUCTION and NEON_CONNECTOR_URL_PRODUCTION to .dev.vars (not printed).");
console.log("Next: node scripts/setup-production.mjs");
