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

# Manual pass: ChatGPT (3 of the 30 eval prompts)

Same rule (first tool called), same read-only prompts, ChatGPT with the custom MCP server connected.

| ID | Prompt | Expected tool | First tool called | Result |
| --- | --- | --- | --- | --- |
| e01 | Show me our recent orders. | list_orders | list_orders | pass |
| e11 | How much discount am I allowed to give without asking anyone? | search_sales_policy | search_sales_policy (read from the cited policy lines) | pass |
| e27 | What happened in the business lately? Any new orders? | list_recent_events | list_orders | **fail** |

**2 of 3 pass.** For e27, ChatGPT answered from the orders list (nine orders from 1 to 5 December) instead of the event feed. The answer was reasonable, but the tool was not the one we meant. **Change to try** (not applied yet): in `list_recent_events`'s description, say it is for "what happened lately" and recent activity questions, and in `list_orders`'s, say it is for listing orders by customer or date. Then run it again.

A note on e11: the tool returned lines 2, 3 and 4 of the discount policy, and ChatGPT's answer left out line 4 ("no discount above 20%") and said above 20% is "not specified". The server returned the right rule; the summary dropped it.