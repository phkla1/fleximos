# Ops Economics Policies

Finance economics policies let Ops and Analytics calculate breakeven, labour cost, and hourly efficiency without hard-coded URL assumptions.

## Policy model

`GET /ops/v1/economics-policies`

Returns effective-dated policy rows:

- `admin_staff_daily_cost_ngn`: total cost of all admin and management staff for one day.
- Rider and driver pay are not stored here. They are calculated from the pay plans in `ops_earnings_config`.
- `operator_labour_share_pct`: no longer used. Kept so that old rows still read.
- `daily_overhead_ngn`: non-labour daily overhead used for breakeven checks.
- `expected_hours_per_operator`: expected labour hours per active operator.
- `effective_from` / `effective_to`: date range for historical correctness.

Each cost figure is resolved on its own: the latest row in force on the day that holds a value above 0. A 0 or omitted figure means "not entered" and never hides an earlier one. URL parameters can still override values for local testing, but saved policies are the normal integration path.

## Create a policy

`POST /ops/v1/economics-policies`

Requires `Authorization: Bearer ...` and `Idempotency-Key`. Finance, admin and owner can call it. The Finance
console (Cost figures) and the Ops admin console both use it.

```json
{
  "policy_name": "Daily economics policy",
  "admin_staff_daily_cost_ngn": 50000,
  "daily_overhead_ngn": 75000,
  "expected_hours_per_operator": 10,
  "effective_from": "2026-06-01"
}
```

Only send the figures that are known. The P&L is calculated on read, so a row with a past
`effective_from` changes past periods immediately.

## Missing figures

`GET /ops/v1/cost-figures` (manager, finance, admin, owner)

Checks every day since the first recorded work. Returns `since`, `missing` (each with `key`, `label`,
`first_missing_date`, `missing_days`, `total_days`), `suggested_from` (the date a new entry should start
so that no gap is left) and `current`. `months_without` lists the months with no `fuel` or no other `running_costs` recorded. `missing` also carries `package_rate`: days when packages were delivered with no allocated price. The finance console banner reads it.

## Dashboard usage

The Analytics console reads costs from `GET /ops/v1/pnl`:

- Labour cost = `admin_staff_ngn + accrued_monthly_pay_ngn + driver_pay_ngn + daily_bonuses_ngn`. Accrued pay is monthly rider pay averaged over the days shown.
- Effective hourly labour cost = `labour cost / expected labour hours`.
- Hourly efficiency = `Net Earnings / expected labour hours`.
- Breakeven surplus or shortfall = `Net Earnings - labour cost - daily_overhead_ngn`. It reads "Breakeven unknown" while `missing_costs` is not empty.

URL parameters can still override values for local testing. These are operational control metrics, not accounting revenue.
