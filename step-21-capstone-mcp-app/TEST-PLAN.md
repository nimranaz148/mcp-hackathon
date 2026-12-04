# TEST-PLAN.md: cross-client test plan

Run this against **staging** first, then after each production release (the short list in RELEASE.md is enough for routine releases). Use two test users in **two different companies**, one admin and one member. Record a screenshot for anything that fails.

## 0. Before you start

- [ ] Staging URL works: `npm run smoke -- <staging url>` is all ok.
- [ ] Staging connected as a custom connector in **claude.ai**, **Claude Desktop** and **ChatGPT** (Plugins).
- [ ] Company A admin, Company A member and Company B admin can each sign in.

## 1. Every tool, in every client

Each prompt should make the model call the tool in column 2. Tick a client when it did, the result was correct and nothing odd showed. The Widget column names the screen to expect where the client supports widgets.

| id | tool | prompt | widget | Claude web | Claude Desktop | ChatGPT | notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e01 | `list_orders` | Show me our recent orders. | OrdersTable | [ ] | [ ] | [ ] | |
| e02 | `list_orders` | What did Karachi Foods order in December 2026? | OrdersTable | [ ] | [ ] | [ ] | |
| e03 | `get_sales_summary` | Chart our revenue by month. | SalesChart | [ ] | [ ] | [ ] | |
| e04 | `get_sales_summary` | Which products make us the most money? | SalesChart | [ ] | [ ] | [ ] | |
| e05 | `get_sales_summary` | Rank our customers by revenue. | SalesChart | [ ] | [ ] | [ ] | |
| e06 | `show_order_form` | I need to enter a new order but I don't have the details handy. | OrderForm | [ ] | [ ] | [ ] | |
| e07 | `create_order` | Create an order for customer cus-karachi-foods dated 2026-12-01 with 10 of prd-basmati-rice-25kg. |  | [ ] | [ ] | [ ] | |
| e08 | `add_to_draft` | Start an order for Zam Zam Traders. Add 5 bags of sugar to it for now, I will add more later. |  | [ ] | [ ] | [ ] | |
| e09 | `view_draft` | What is in my draft order? |  | [ ] | [ ] | [ ] | |
| e10 | `submit_draft` | My draft is ready, place the order. |  | [ ] | [ ] | [ ] | |
| e11 | `search_sales_policy` | How much discount am I allowed to give without asking anyone? |  | [ ] | [ ] | [ ] | |
| e12 | `search_sales_policy` | Can a customer send back opened goods for their money? |  | [ ] | [ ] | [ ] | |
| e13 | `find_products` | Do we have something for frying and cooking? |  | [ ] | [ ] | [ ] | |
| e14 | `describe_schema` | Why was the sales database split into several tables? Show me the schema. |  | [ ] | [ ] | [ ] | |
| e15 | `compare_designs` | Compare the flat sales design with the normalized one. |  | [ ] | [ ] | [ ] | |
| e16 | `get_company_settings` | What currency and sales threshold are set for our company? |  | [ ] | [ ] | [ ] | |
| e17 | `update_company_settings` | Set our large-sale threshold to 500000. |  | [ ] | [ ] | [ ] | |
| e18 | `list_my_companies` | Which companies am I a member of? |  | [ ] | [ ] | [ ] | |
| e19 | `list_company_members` | Who is on my team? |  | [ ] | [ ] | [ ] | |
| e20 | `invite_member` | Invite sara@example.com to join us as a member. |  | [ ] | [ ] | [ ] | |
| e21 | `remove_member` | Remove ali@example.com from the company. |  | [ ] | [ ] | [ ] | |
| e22 | `bulk_import_orders` | Import these orders: customer_id,product_id,quantity,ordered_on cus-karachi-foods,prd-tea-500g,3,2026-12-02 |  | [ ] | [ ] | [ ] | |
| e23 | `get_import_status` | Has my import finished? |  | [ ] | [ ] | [ ] | |
| e24 | `generate_sales_report` | Generate our full-year sales report for 2026. | TaskStatus | [ ] | [ ] | [ ] | |
| e25 | `get_report_status` | How is the sales report coming along? |  | [ ] | [ ] | [ ] | |
| e26 | `approve_report` | The report looks right, approve and publish it. |  | [ ] | [ ] | [ ] | |
| e27 | `list_recent_events` | What happened in the business lately? Any new orders? |  | [ ] | [ ] | [ ] | |
| e28 | `list_audit_log` | Who has been using this assistant and what did they do? |  | [ ] | [ ] | [ ] | |
| e29 | `cancel_report` | Stop that report, we don't need it anymore. |  | [ ] | [ ] | [ ] | |
| e30 | `update_company_playbook` | Our sales targets are 500k a month. Save that in the company playbook. |  | [ ] | [ ] | [ ] | |
| x1 | `answer_business_question` | "What was our best month?" | | [ ] | [ ] | [ ] | |
| x2 | `start_sales_report` | "Start a quick one-year report without the task screen." | | [ ] | [ ] | [ ] | |
| x3 | `clear_draft` | "Throw away my draft order." | | [ ] | [ ] | [ ] | |
| x4 | `confirm_report` | Start a 3-year report, then "yes, run it". | | [ ] | [ ] | [ ] | |

## 2. Widgets: rendering, theming, callbacks, errors

For each of **OrdersTable**, **SalesChart**, **OrderForm**, **TaskStatus**:

- [ ] Renders inside the chat (not a blank box, not raw HTML).
- [ ] Follows light and dark theme, and changes when you switch the theme.
- [ ] Works at phone width (resize the window or use the mobile app).
- [ ] Its buttons call the tool back (Load more, regroup, Create order, Run it / Cancel).
- [ ] An error is shown in the widget, not swallowed (try an unknown customer in OrderForm).
- [ ] Nothing outside the iframe is blocked in the browser console (CSP errors in the widget's own console).

Note what differs between clients here: ____________________

## 3. Sign-in and the company boundary

- [ ] First connect: sign in, consent screen, tools appear.
- [ ] Company A user never sees Company B's orders, settings, policies, reports, events, drafts or imports (ask for an order id that belongs to B: refused with the same message as a missing one).
- [ ] Member calling an admin tool: clear 403 explanation.
- [ ] Remove the member (admin does it): the member's very next call is refused.
- [ ] Reconnect after removal: the company no longer works for that user.

## 4. Confirmations and background work

- [ ] `remove_member`, `cancel_report` and replacing a policy document ask for a typed confirmation; a wrong word changes nothing. Note per client whether a form appears or the two-call token fallback is used.
- [ ] Import `data/sample-orders.csv`: 3 rows done, 4 failed with reasons; status ends `done`.
- [ ] 3-year report: asks for confirmation (`input_required`), runs after "yes", can be cancelled mid-run, and publishes only after an admin approves.
- [ ] Rate limit: 21 quick changes in a minute: the 21st gets a clear retry-after message.

## 5. Extensions that may not be supported yet

Look up each client in the [support matrix](https://modelcontextprotocol.io/extensions/client-matrix) and note what you saw:

| Extension | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| Skills over MCP (skills list, approval prompt) | | | |
| Tasks | | | |
| Events | | | |
| Elicitation form | | | |

Where an extension is missing, confirm the plain-tool fallback works (`get_report_status`, `confirm_report`, `cancel_report`, `list_recent_events`).

## 6. Result

- Date, release version, tester: ____________________
- Failures and the fix (description change, bug, or accepted difference): ____________________