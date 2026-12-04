/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import wranglerText from "../wrangler.jsonc?raw";
import pkg from "../package.json";

/**
 * The environments are config, and config is where "oops, staging shares production's
 * database" happens. These tests read wrangler.jsonc and fail if the separation breaks.
 */

// JSONC with only whole-line comments (by convention in this file).
const config = JSON.parse(wranglerText.replace(/^\s*\/\/.*$/gm, "")) as {
  name: string;
  vars: Record<string, string>;
  env: Record<string, Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

const envs = ["staging", "production"] as const;
const bindingNames = (e: Record<string, any>) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
  d1: e.d1_databases.map((d: any) => d.binding), // eslint-disable-line @typescript-eslint/no-explicit-any
  kv: e.kv_namespaces.map((k: any) => k.binding), // eslint-disable-line @typescript-eslint/no-explicit-any
  do: e.durable_objects.bindings.map((b: any) => b.name), // eslint-disable-line @typescript-eslint/no-explicit-any
  queues: e.queues.producers.map((q: any) => q.binding), // eslint-disable-line @typescript-eslint/no-explicit-any
  workflows: e.workflows.map((w: any) => w.binding), // eslint-disable-line @typescript-eslint/no-explicit-any
  ai: e.ai?.binding,
});

describe("environments", () => {
  it("defines staging and production", () => {
    expect(Object.keys(config.env).sort()).toEqual(["production", "staging"]);
  });

  it("gives every environment every binding the code uses (bindings are not inherited)", () => {
    for (const name of envs) {
      const b = bindingNames(config.env[name]);
      expect(b.d1, name).toEqual(["AUTH_DB"]);
      expect(b.kv, name).toEqual(["SETTINGS_KV"]);
      expect(b.do, name).toEqual(["USER_STATE"]);
      expect(b.queues.sort(), name).toEqual(["ORDER_IMPORTS", "SALES_EVENTS"]);
      expect(b.workflows, name).toEqual(["SALES_REPORT"]);
      expect(b.ai, name).toBe("AI");
      expect(config.env[name].migrations, name).toBeDefined();
    }
  });

  it("shares no resource name between staging and production", () => {
    const names = (e: Record<string, any>) => [ // eslint-disable-line @typescript-eslint/no-explicit-any
      e.name,
      ...e.d1_databases.map((d: any) => d.database_name), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...e.queues.producers.map((q: any) => q.queue), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...e.queues.consumers.flatMap((c: any) => [c.queue, c.dead_letter_queue]), // eslint-disable-line @typescript-eslint/no-explicit-any
      ...e.workflows.map((w: any) => w.name), // eslint-disable-line @typescript-eslint/no-explicit-any
    ];
    const staging = new Set(names(config.env.staging));
    for (const n of names(config.env.production)) expect(staging.has(n), `${n} is used by both environments`).toBe(false);
  });

  it("gives each environment its own public URL, and never localhost outside dev", () => {
    expect(config.env.staging.vars.BETTER_AUTH_URL).not.toBe(config.env.production.vars.BETTER_AUTH_URL);
    for (const name of envs) expect(config.env[name].vars.BETTER_AUTH_URL).toMatch(/^https:\/\//);
    expect(config.vars.BETTER_AUTH_URL).toContain("localhost");
  });

  it("keeps each queue's dead-letter queue", () => {
    for (const name of envs) for (const c of config.env[name].queues.consumers) expect(c.dead_letter_queue, `${name}/${c.queue}`).toBeTruthy();
  });

  it("holds no secret in the config", () => {
    const text = wranglerText.replace(/^\s*\/\/.*$/gm, "");
    expect(text).not.toMatch(/postgres(ql)?:\/\//i);
    expect(text).not.toMatch(/(secret|password|token)"\s*:/i);
  });
});

describe("deploy scripts", () => {
  const scripts = (pkg as { scripts: Record<string, string> }).scripts;

  it("always names the environment, and plain deploy refuses", () => {
    expect(scripts["deploy:staging"]).toContain("--env staging");
    expect(scripts["deploy:production"]).toContain("--env production");
    expect(scripts.deploy).toContain("exit 1");
  });

  it("builds the widgets before every deploy", () => {
    expect(scripts["deploy:staging"]).toContain("build:widgets");
    expect(scripts["deploy:production"]).toContain("build:widgets");
  });
});