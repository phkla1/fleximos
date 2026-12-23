#!/bin/bash
# Whole browser suite as 6 separate stacks: desktop/mobile x (supervisor, ops-admin, the rest).
cd "$(dirname "$0")/.."; S=$(mktemp -d); fail=0
REST="tests/e2e/developer-portal.spec.mjs tests/e2e/hr-admin-console.spec.mjs tests/e2e/operator-pwa.spec.mjs tests/e2e/ops-admin-backfill.spec.mjs tests/e2e/ops-admin-documents.spec.mjs tests/e2e/ops-admin-imports.spec.mjs tests/e2e/ops-console-fuel-receipt.spec.mjs tests/e2e/role-consoles.spec.mjs"
i=0
run() { FLEXI_E2E_OFFSET=$((i*1000)) npx playwright test tests/e2e/seed.setup.mjs "$@" > $S/e2e_$i.txt 2>&1; }
for P in chromium-desktop mobile-chrome; do
 i=$((i+1)); run tests/e2e/ops-console.spec.mjs --project=$P -g "seed demo|Supervisor Ops console" &
 i=$((i+1)); run tests/e2e/ops-console.spec.mjs --project=$P -g "seed demo|Ops admin console" &
 i=$((i+1)); run $REST --project=$P &
done; wait
for i in 1 2 3 4 5 6; do
  echo "=== stack $i ($S/e2e_$i.txt)"
  grep -E "^ +[0-9]+ (failed|passed|skipped|did not run|flaky)|✘" "$S/e2e_$i.txt"
  if ! grep -qE "^ +[0-9]+ passed" "$S/e2e_$i.txt" || grep -qE "^ +[0-9]+ (failed|did not run)" "$S/e2e_$i.txt"; then fail=1; fi
done
exit $fail
