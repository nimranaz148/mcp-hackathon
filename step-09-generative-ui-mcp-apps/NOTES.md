# Step 09 — Generative UI with MCP Apps

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 09's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built

- `widgets/`: React widgets, one HTML entry each, sharing `widgets/src/host.tsx` (connect, theme, `callTool`) and `widget.css` (light/dark tokens).
  - `OrdersTable` for `list_orders` (filters kept, "Load more" calls the tool back through the host).
  - `SalesChart` for `get_sales_summary` (bars, regroup buttons call the tool back).
  - `OrderForm` for `show_order_form` (calls `create_order` from inside the widget, then `updateModelContext`).
- `scripts/build-widgets.mjs` (`npm run build:widgets`): Vite + singlefile, one self-contained HTML per widget in `src/widget-html/` (git-ignored, built before `dev`, `test` and `deploy`).
- `src/widgets.ts`: registers the three `ui://stockroom/...` resources (mime `text/html;profile=mcp-app`) and the `show_order_form` tool; tools link with `_meta.ui.resourceUri`.
- `tests/widgets.spec.ts`: portability checklist as tests (self-contained, size budget, no client-specific APIs, no raw HTML).
- Typecheck passes for the Worker (`tsc`) and the widgets (`tsc -p widgets`). Widgets build.

## Notes

- Each widget is about 450 KB because the MCP Apps client is inlined. That is under the test budget (800 KB).
- Standard APIs only (`@modelcontextprotocol/ext-apps`), no `window.openai`.
- `@modelcontextprotocol/client` is a peer dependency of ext-apps, so it is in devDependencies.

## Screenshots

`claude.png` (orders table), `claude-2.png` (dashboard) and `chatgpt.png` (orders table in ChatGPT), taken against the combined staging server.