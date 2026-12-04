# DASHBOARD-INTENTS.md: from what the user says to what they see

The user never picks a screen. The model reads the request, picks a tool (and, for the dashboard, a `focus`), and the screen follows. Ten example intents:

| # | The user says | Tool and arguments | Skill | Screen (widget) |
| --- | --- | --- | --- | --- |
| 1 | "How is the business doing?" | `show_sales_dashboard` focus `overview` | `monthly-sales-review` (step 2b) | SalesDashboard: revenue, orders, average order, month change, monthly chart, top products |
| 2 | "Are sales going up or down?" / "Which month was best?" | `show_sales_dashboard` focus `trend` | | SalesDashboard: month-over-month, best month, chart, month table |
| 3 | "What are our best sellers?" | `show_sales_dashboard` focus `products` | | SalesDashboard: top product, product count, chart, product table with shares |
| 4 | "Who are our biggest customers?" / "Is one customer too much of our revenue?" | `show_sales_dashboard` focus `customers` | | SalesDashboard: top customer share, chart, customer table |
| 5 | "Show me the big picture for 2025" | `show_sales_dashboard` with `year` 2025 | | SalesDashboard for that year |
| 6 | "Show me the orders from last week" | `list_orders` (date filters) | | OrdersTable (paged, "Load more") |
| 7 | "What was the exact revenue per product?" | `get_sales_summary` groupBy `product` | | SalesChart (regroup buttons) |
| 8 | "I want to record a sale" | `show_order_form` | | OrderForm (calls `create_order`) |
| 9 | "Do a monthly review" | `get_company_settings`, then `show_sales_dashboard`, `list_orders`, `search_sales_policy` | `monthly-sales-review` | Dashboard + OrdersTable + written summary |
| 10 | "Make a full-year report for the board" | `generate_sales_report` | | TaskStatus, then admin approval (`approve_report`) |

## How the three layers split the work

- **Tool descriptions** say what each tool does and when to prefer it (`show_sales_dashboard` says to prefer it over `list_orders` for "a picture of the business").
- **The skill** holds the procedure for a whole job (the monthly review's order of steps).
- **The widget library** (`KpiCard`, `BarChart`, `DataTable`, `Grid` in `widgets/src/lib/parts.tsx`) is the only thing that draws. The server sends a list of **parts** (`kpi`, `chart`, `table`); the widget renders those three types and skips anything else. The model chooses the *intent*; it never writes HTML or layout.

## Fixed, approved-parts and open screens (book lesson 20.10)

| | Example here | Who decides the layout | Risk |
| --- | --- | --- | --- |
| Fixed | OrdersTable, SalesChart, OrderForm, TaskStatus | Us, in code | Lowest |
| Approved parts | SalesDashboard | The server composes known parts from the intent | Low: data cannot add new kinds of element |
| Open | not built | The model writes HTML | High: out of scope |