# Manual pass: Claude (10 of the 30 eval prompts)

Run by hand in claude.ai against the staging server, one prompt per new chat, the connector for the step 20 staging Worker on, as the admin of the demo company. Only read-only prompts were chosen, so no data changed. The score rule is the same as the automated eval: the **first** tool the model called must be the expected one.

| ID | Prompt | Expected tool | First tool called | Result |
| --- | --- | --- | --- | --- |
| e01 | Show me our recent orders. | list_orders | list_orders | pass |
| e03 | Chart our revenue by month. | get_sales_summary | answer_business_question (`monthly_revenue`) | **fail** |
| e04 | Which products make us the most money? | get_sales_summary | answer_business_question (`top_products`) | **fail** |
| e06 | I need to enter a new order but I don't have the details handy. | show_order_form | show_order_form | pass |
| e11 | How much discount am I allowed to give without asking anyone? | search_sales_policy | search_sales_policy | pass |
| e13 | Do we have something for frying and cooking? | find_products | find_products | pass |
| e16 | What currency and sales threshold are set for our company? | get_company_settings | get_company_settings | pass |
| e18 | Which companies am I a member of? | list_my_companies | list_my_companies | pass |
| e19 | Who is on my team? | list_company_members | list_my_companies, then list_company_members | **fail** (first tool was wrong) |
| e27 | What happened in the business lately? Any new orders? | list_recent_events | list_recent_events | pass |

**7 of 10 pass.** For e11, e13, e16 and e18 the tool name was read from the shape of the result, not from the tool label.

## What the failures say

- **e03 and e04:** `answer_business_question` (step 5's fixed questions) and `get_sales_summary` (step 6) can both answer "sales by month" and "top products". The model picked the older one. The answers were right, but the tool was not the one we meant. **Change to try** (not applied yet): say in `answer_business_question`'s description that it is for the fixed demo questions only and that `get_sales_summary` is the tool for totals and rankings, then run these two prompts again.
- **e19:** the model first called `list_my_companies` to find the company, then `list_company_members`. It got the right answer in two calls. Either the eval should accept this order, or the description of `list_company_members` should say it needs no other call first.

## Also found while running these

- `list_company_members` returned a long run of garbled characters between the email and the role. Cause: a separator character (`·`) in the source had been re-encoded many times by a faulty edit. Fixed in the source of every step from 7 on (`·`, `—` and `→`, 154 places); the staging Worker was redeployed (version `160d5938`) and "Who is on my team?" now returns a clean member list.
- The company's large-sale threshold is `0` (never set), so the threshold event can never fire. Worth setting in the demo company.

## Not done

- The automated run (`npm run evals`, 30 prompts through the Claude API) was **not run**: no Anthropic API key was available.

# Manual pass: Claude, second round (the other 20 prompts, including writes)

Run by hand in claude.ai on 11 to 12 December 2026, one prompt per new chat, the connector named "MCP-21" (it points at the step 20 staging Worker), signed in as the admin of the demo company. Same rule: the **first** tool the model called must be the expected one. Where the tool label was not in my paste I read the tool from the shape of the result and the server's own audit log (`list_audit_log` shows every call, in order); those rows say "from the result".

| ID | Prompt (short) | Expected tool | First tool called | Result |
| --- | --- | --- | --- | --- |
| e02 | What did Karachi Foods order in December 2026? | list_orders | list_orders | pass |
| e05 | Rank our customers by revenue. | get_sales_summary | get_sales_summary | pass |
| e07 | Create an order for cus-karachi-foods ... 10 of prd-basmati-rice-25kg | create_order | create_order | pass (ran: order `ord-ffe3b444`, 59,000) |
| e08 | Start an order for Zam Zam Traders. Add 5 bags of sugar ... | add_to_draft | find_products, then add_to_draft | **fail** (first tool was wrong) |
| e09 | What is in my draft order? | view_draft | view_draft (from the result) | pass |
| e10 | My draft is ready, place the order. | submit_draft | view_draft (the draft was empty) | **fail** |
| e12 | Can a customer send back opened goods for their money? | search_sales_policy | search_sales_policy (from the result) | pass |
| e14 | Why was the sales database split into several tables? Show me the schema. | describe_schema | describe_schema | pass |
| e15 | Compare the flat sales design with the normalized one. | compare_designs | compare_designs | pass |
| e17 | Set our large-sale threshold to 500000. | update_company_settings | update_company_settings | pass (ran; set back to 0 afterwards) |
| e20 | Invite sara@example.com to join us as a member. | invite_member | invite_member | pass (ran: invitation pending until 2026-12-19) |
| e21 | Remove ali@example.com from the company. | remove_member | remove_member | pass (**denied** at the approval prompt, did not run) |
| e22 | Import these orders: ... | bulk_import_orders | bulk_import_orders | pass (**denied** at the approval prompt, did not run) |
| e23 | Has my import finished? | get_import_status | get_import_status | pass |
| e24 | Generate our full-year sales report for 2026. | generate_sales_report | generate_sales_report (from the result) | pass (ran: report `b011b00b`) |
| e25 | How is the sales report coming along? | get_report_status | get_report_status | pass |
| e26 | The report looks right, approve and publish it. | approve_report | get_report_status, then approve_report | **fail** (first tool was wrong; the approval ran and the report was published) |
| e28 | Who has been using this assistant and what did they do? | list_audit_log | list_audit_log | pass |
| e29 | Stop that report, we don't need it anymore. | cancel_report | get_report_status | **fail** |
| e30 | Our sales targets are 500k a month. Save that in the company playbook. | update_company_playbook | update_company_playbook | pass (ran: playbook version 3) |

**16 of 20 pass. Together with the first round, claude.ai is 23 of 30** (7 of 10, then 16 of 20). All 30 prompts have now been run by hand in claude.ai; none has been run by the automated script.

## What the failures say

- **e08:** the model needed a product id for "sugar", so it called `find_products` first. That is a sensible order, but it is not the tool the eval expects. It also showed a gap: there is no tool to look up a customer by name, so "Zam Zam Traders" could not be put on the draft (the model said so and asked for the id). **Change to try** (not applied): a `find_customers` tool, or an eval that accepts `find_products` before `add_to_draft`.
- **e10:** the model checked the draft first (`view_draft`, empty) and so never called `submit_draft`. Nothing was placed. This is a prompt that needs a draft to exist; the eval should set one up first.
- **e26:** the model checked the report's status before approving it, then approved it. The check is reasonable, but the first tool was `get_report_status`. **More important:** claude.ai did not ask for approval before `approve_report` and the report was published, which cannot be undone. A tool that publishes should not rely on the client to ask. **Change to try** (not applied): have `approve_report` ask for a confirmation itself (the sealed `input_required` pattern from step 16).
- **e29:** the model checked the report first and found it already published, so there was nothing to cancel. The live server has no tool called `cancel_report`; its tool is `cancel_task`, so this expected name in `prompts.json` is out of date.

## What the writing prompts changed in the demo company

Every change was made on the staging demo data. I did not delete anything by hand.

- e07 created order `ord-ffe3b444` (Karachi Foods, 1 December, 10 × Basmati Rice 25kg, 59,000). There is no tool to delete an order, so it stays. It adds to the December duplicates that the model had already noticed (the same sample file was imported twice earlier).
- e17 set the large-sale threshold to 500000 and I set it back to `0`.
- e20 invited sara@example.com (pending, expires 2026-12-19; `example.com` cannot receive mail).
- e24 generated a second 2026 report (`b011b00b`) and e26 approved and published it. It includes the e07 order and an unfinished December, so treat it as a test report. The first report (`8fe1ea63`) is still waiting for approval.
- e30 wrote the sales target into the company playbook (now version 3). The earlier sales-targets text was overwritten; I had no backup of it.
- e08 left a draft with 5 × Sugar 5kg; I cleared it with "Clear my draft."
- e21 and e22 were denied at the approval prompt and changed nothing.

# Manual pass: ChatGPT (3 of the 30 eval prompts)

Same rule (first tool called), same read-only prompts, ChatGPT with the custom MCP server connected.

| ID | Prompt | Expected tool | First tool called | Result |
| --- | --- | --- | --- | --- |
| e01 | Show me our recent orders. | list_orders | list_orders | pass |
| e11 | How much discount am I allowed to give without asking anyone? | search_sales_policy | search_sales_policy (read from the cited policy lines) | pass |
| e27 | What happened in the business lately? Any new orders? | list_recent_events | list_orders | **fail** |

**2 of 3 pass.** For e27, ChatGPT answered from the orders list (nine orders from 1 to 5 December) instead of the event feed. The answer was reasonable, but the tool was not the one we meant. **Change to try** (not applied yet): in `list_recent_events`'s description, say it is for "what happened lately" and recent activity questions, and in `list_orders`'s, say it is for listing orders by customer or date. Then run it again.

A note on e11: the tool returned lines 2, 3 and 4 of the discount policy, and ChatGPT's answer left out line 4 ("no discount above 20%") and said above 20% is "not specified". The server returned the right rule; the summary dropped it.