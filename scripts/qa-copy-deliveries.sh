#!/usr/bin/env bash
# Give QA realistic deliveries by copying production's daily counts onto QA's own
# drivers and riders. QA has no live Speedaf or Jumia connection, so without this its
# deliveries go stale.
#
# Run on the box:  ssh lawani@212.71.252.254 'bash -s' < scripts/qa-copy-deliveries.sh
#
# - Production is only read. Counts and fees are copied; no names, phones, addresses
#   or waybills. Each production person is matched to a QA person of the same class
#   by position, not by identity.
# - Safe to repeat: it replaces only the batches it made before (batch_id qacopy_*).
set -euo pipefail

db_url() { ( set -a; source <(grep -E '^FLEXI_OPS_DATABASE_URL=' "$1"); echo "$FLEXI_OPS_DATABASE_URL" ); }
PROD=$(db_url ~/fleximos-data/fleximos.env)
QA=$(db_url ~/qamos-data/fleximos.env)
name() { psql "$1" -XAtc 'select current_database()'; }
[ "$(name "$PROD")" = fleximos_prod_ops ] || { echo "Unexpected source database"; exit 1; }
[ "$(name "$QA")" = fleximos_ops ] || { echo "Unexpected QA database"; exit 1; }

dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT; chmod 700 "$dir"

PGOPTIONS='-c default_transaction_read_only=on' psql "$PROD" -X -q -v ON_ERROR_STOP=1 > "$dir/rows.csv" <<'SQL'
COPY (
  WITH rows AS (
    SELECT b.batch_id, b.batch_date, b.delivery_customer_id, o.operator_class, a.*
    FROM (SELECT batch_id AS b_id, operator_id, assigned_count, delivered_count, failed_count, returned_count, contract_revenue_ngn
          FROM ops_delivery_assignments) a
    JOIN ops_delivery_batches b ON b.batch_id = a.b_id
    JOIN ops_operators o ON o.operator_id = a.operator_id AND o.is_test = false
  )
  SELECT md5(batch_id), batch_date, delivery_customer_id, operator_class,
         DENSE_RANK() OVER (PARTITION BY operator_class ORDER BY operator_id),
         assigned_count, delivered_count, failed_count, returned_count, contract_revenue_ngn
  FROM rows
) TO STDOUT WITH CSV
SQL

psql "$QA" -X -q -v ON_ERROR_STOP=1 <<SQL
BEGIN;
CREATE TEMP TABLE src (batch_key TEXT, batch_date DATE, delivery_customer_id TEXT, operator_class TEXT, person_no INT,
  assigned_count INT, delivered_count INT, failed_count INT, returned_count INT, contract_revenue_ngn NUMERIC) ON COMMIT DROP;
\\copy src FROM '$dir/rows.csv' WITH CSV
CREATE TEMP TABLE people ON COMMIT DROP AS
  SELECT operator_id, amoeba_id, operator_class, ROW_NUMBER() OVER (PARTITION BY operator_class ORDER BY operator_id) AS person_no
  FROM ops_operators WHERE operator_status = 'active' AND is_test = false AND amoeba_id IS NOT NULL;
CREATE TEMP TABLE new_rows ON COMMIT DROP AS
  SELECT s.*, p.operator_id, p.amoeba_id, 'qacopy_' || LEFT(md5(s.batch_key || p.amoeba_id), 26) AS batch_id
  FROM src s JOIN people p USING (operator_class, person_no);
DO \$\$ BEGIN
  IF (SELECT COUNT(*) FROM new_rows) <> (SELECT COUNT(*) FROM src) OR NOT EXISTS (SELECT 1 FROM src) THEN
    RAISE EXCEPTION 'Nothing to copy, or QA has fewer people than production';
  END IF;
END \$\$;
DELETE FROM ops_delivery_assignments WHERE batch_id LIKE 'qacopy\\_%';
DELETE FROM ops_delivery_batches WHERE batch_id LIKE 'qacopy\\_%';
INSERT INTO ops_delivery_batches (batch_id, delivery_customer_id, amoeba_id, batch_date, manifest_ref, status,
    expected_count, received_count, sorted_count, counts_source, notes, created_by_person_id, closed_at, created_at, updated_at)
  SELECT batch_id, delivery_customer_id, amoeba_id, batch_date, 'QA-COPY', 'closed',
    SUM(assigned_count), SUM(assigned_count), SUM(assigned_count), 'production_copy', 'Test data: counts copied from production',
    'person_system', now(), now(), now()
  FROM new_rows GROUP BY 1, 2, 3, 4;
INSERT INTO ops_delivery_assignments (assignment_id, batch_id, operator_id, assigned_count, delivered_count, failed_count,
    returned_count, contract_revenue_ngn, status, counts_source, updated_by_person_id, created_at, updated_at)
  SELECT 'qacopy_' || LEFT(md5(batch_id || operator_id), 26), batch_id, operator_id, assigned_count, delivered_count, failed_count,
    returned_count, contract_revenue_ngn, 'completed', 'production_copy', 'person_system', now(), now()
  FROM new_rows;
COMMIT;
SELECT o.operator_class, c.name AS customer, MIN(b.batch_date) AS first_day, MAX(b.batch_date) AS last_day,
  COUNT(DISTINCT a.operator_id) AS people, SUM(a.delivered_count) AS delivered
FROM ops_delivery_assignments a JOIN ops_delivery_batches b USING (batch_id)
JOIN ops_delivery_customers c USING (delivery_customer_id) JOIN ops_operators o USING (operator_id)
WHERE b.batch_id LIKE 'qacopy\\_%' GROUP BY 1, 2 ORDER BY 1, 2;
SQL
