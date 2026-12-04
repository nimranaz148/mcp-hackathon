/* eslint-disable */
// Hand-edited, in the shape `wrangler types --include-runtime=false` produces (it crashes on
// some Windows machines: workerd 0xc0000005). Regenerate it on a working machine.
interface __BaseEnv_Env {
	// Auth data only (users, sessions, OAuth clients, organizations).
	AUTH_DB: D1Database;
	// The public URL of this Worker; Better Auth uses it as the OAuth issuer.
	BETTER_AUTH_URL: string;
	// Set with `wrangler secret put <NAME>`, never in the repo:
	BETTER_AUTH_SECRET: string;
	NEON_DATABASE_URL: string;
	// The HMAC key that seals confirmation state (32+ characters).
	REQUEST_STATE_SECRET: string;
	// Hyperdrive in front of Neon, once created (optional until then).
	HYPERDRIVE?: Hyperdrive;
	// EXTRA 1: one UserState Durable Object per user (org:<orgId>:user:<userId>).
	USER_STATE: DurableObjectNamespace<import("./src/user-state").UserState>;
}
declare namespace Cloudflare {
	interface GlobalProps {
		mainModule: typeof import("./src/index");
	}
	interface Env extends __BaseEnv_Env {}
}
interface Env extends __BaseEnv_Env {}
declare module "*.txt" { const value: string; export default value; }
declare module "*.html" { const value: string; export default value; }
declare module "*.sql" { const value: string; export default value; }
declare module "*.bin" { const value: ArrayBuffer; export default value; }
declare module "*.wasm" { const value: WebAssembly.Module; export default value; }
declare module "*.wasm?module" { const value: WebAssembly.Module; export default value; }