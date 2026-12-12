# Step 19 — Generative UI dashboard

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 19's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `show_sales_dashboard` (`src/dashboard-tools.ts`): the intent-driven dashboard. The model picks `focus` (`overview`, `trend`, `products`, `customers`) and optional `year`; the server reads live data for the signed-in company (RLS) and composes **approved parts**; the `SalesDashboard` widget draws them. The description says when to prefer it over `list_orders` / `get_sales_summary`.
- `src/dashboard-logic.ts`: intent -> parts (pure, unit-tested): `kpi`, `chart`, `table` only, month-over-month, shares, empty-company handling, plus a text summary for clients without widgets.
- **Widget library** (`widgets/src/lib/parts.tsx` + shared tokens in `widget.css`): `KpiCard`, `BarChart`, `DataTable`, `Grid`. `SalesChart` was refactored to use `BarChart`; `SalesDashboard` composes all of them. React escapes everything; no `innerHTML`.
- `monthly-sales-review` skill gains step 2b (start with the dashboard, then drill in).
- `DASHBOARD-INTENTS.md`: ten intents mapped to tools, skill and screen, and the fixed / approved-parts / open comparison.
- `evals/dashboard-prompts.json`: 20 prompts (`npm run evals -- --file evals/dashboard-prompts.json`), scored on tool and arguments, widget derived from the tool.
- `tests/dashboard.spec.ts`; widget tests updated. Typecheck passes (Worker and widgets); widgets build; the intent-to-parts logic was run in Node.

## Screenshots

Two different intents, two different dashboards, in both clients:

- **Customers** (`focus: customers`): KPI cards for the top customer and active customers, a bar chart of revenue by customer and a table. `claude.png`, `claude-3.png` (the table part) and `chatgpt.png`.
- **Monthly trend** (`focus: trend`): KPI cards for the latest month against the previous one and for the best month, and a bar chart of revenue by month. `claude-2.png` and `chatgpt-2.png`.
## What was seen in the clients (honest notes)

- "Show me a dashboard of our top customers" calls `show_sales_dashboard` with the customers focus in both clients and renders the `SalesDashboard` widget: KPI cards, a bar chart and a table (`claude.png`, `claude-3.png`, `chatgpt.png`).
- "Are sales going up or down this year?" did **not** reach the dashboard in Claude: it called `answer_business_question` (step 5's fixed questions) and answered with a text table. This is the same overlap seen in the step 17 eval (e03, e04, and `d04` in `evals/dashboard-prompts.json`). A prompt that names the dashboard ("Show me a sales dashboard focused on the monthly trend") does reach it. The description change to try (say in `answer_business_question` that it is for the fixed demo questions and that dashboards and totals belong to the other tools) is not applied yet.
## Retrospective: where generative UI helped, and where a fixed UI would be better

**Helped**
- *Open questions.* "How is the business doing?" has no menu path. One tool call with `focus: overview` replaced four clicks in a conventional app, and the user never had to know the screens exist.
- *Mixed requests.* The monthly review combined a dashboard, a table and a written summary in one conversation, which a fixed UI would need a custom "report" screen for.
- *Little UI code per question.* New questions needed a new `focus`, not a new page.

**A fixed UI would be better**
- *Repeated daily work.* Entering twenty orders is faster in a form that stays open than by asking each time; OrderForm exists for the case where details are missing, but a heavy user wants a real screen.
- *Precise comparison.* Seeing the same numbers in the same place every morning builds trust; a model may pick `trend` one day and `overview` the next.
- *Predictability and accountability.* Anything a customer's auditor will look at (the published board report) should not depend on what the model decided to show.
- *Cost and latency.* Each intent costs a model turn plus a tool call.

**Rule of thumb used here:** generate the *choice* of screen (intent), keep the *contents* of each screen fixed and approved, and give routine work a fixed screen.

## Still to do by hand

1. Own resources, secrets, deploy (see step 18's RELEASE.md; copy `.github/workflows/step-18-release.yml` for this step if you want CI, changing the folder name).
2. Run both eval sets (`npm run evals`, then with `--file evals/dashboard-prompts.json`) and the dashboard prompts by hand in Claude and ChatGPT; record results here.
3. Look at the dashboard in light and dark themes and at phone width; screenshots `claude.png`, `chatgpt.png`.
## Reflection

- **What I learned:** I learned that the model can choose which dashboard fits the question, while the server composes it from approved parts. For repeated daily work, a fixed screen can still be better.
- **What was hard, and how I got past it:** "Are sales going up or down this year?" went to `answer_business_question` instead of the dashboard. Naming the dashboard and the monthly trend in the prompt worked as a workaround, but the tool description still needs fixing.
- **What I will learn next on my own:** I will improve the overlapping tool descriptions and run the dashboard eval prompts to check the right tool is chosen.