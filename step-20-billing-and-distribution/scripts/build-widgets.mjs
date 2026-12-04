import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Builds each widget into ONE self-contained HTML file (React, CSS and the
 * MCP Apps client all inlined) in src/widget-html/, which the Worker imports as text.
 *
 * A widget runs in a sandboxed iframe that cannot fetch scripts or styles from
 * anywhere, so nothing may be left as a separate file. Run it before every deploy
 * (`npm run deploy` does).
 */
const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const widgets = ["orders-table", "sales-chart", "order-form", "task-status", "sales-dashboard", "plan-status"];

for (const name of widgets) {
  await build({
    root: path.join(stepRoot, "widgets"),
    configFile: false,
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    build: {
      outDir: path.join(stepRoot, "src", "widget-html"),
      emptyOutDir: false,
      // One entry per build: single-file output cannot share chunks between pages.
      rollupOptions: { input: path.join(stepRoot, "widgets", `${name}.html`) },
    },
  });
  console.log(`built ${name}`);
}