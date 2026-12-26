#!/usr/bin/env bash
# Runs the database, API and browser tests against the system started from its images
# (docker-compose.images.yml), then the tests that need the built worker. Used by CI's `images`
# job and by hand: ENV_FILE=local.env TAG=p5 scripts/test-images.sh
#
# The settings file must hold POSTGRES_PASSWORD and the app's secrets. The tests reach the
# database on port 5441 and Mailpit on 8026 (SMTP 1026), all published by the `net` service.
# STEPS picks what to run (default: all): up firstrun api e2e worker down
# (firstrun must come before the other tests: the command refuses once a super admin exists)
set -uo pipefail
cd "$(dirname "$0")/.."
: "${ENV_FILE:?set ENV_FILE}" "${TAG:?set TAG}"
export ENV_FILE TAG
set -a; . "./$ENV_FILE"; set +a
export DATABASE_URL="postgresql://fb:${POSTGRES_PASSWORD}@localhost:5441/fb_images"
# Uploaded files, shared with the web container (the tests read the stored files)
root=$(pwd -W 2>/dev/null || pwd)
export DOCUMENTS_DIR="$root/.data/images/documents" CREATIVES_DIR="$root/.data/images/creatives"
export DOCUMENT_STORAGE_DIR="$DOCUMENTS_DIR" CREATIVE_STORAGE_DIR="$CREATIVES_DIR"
# Receivers some tests start are called both by the app in the containers and by the tests
# themselves, so they need an address both can reach: this machine's own network address (a UDP
# "connect" picks the outgoing interface and sends nothing). host.docker.internal is not used: on
# the test machine it can be stale (it comes from the hosts file).
if [ -z "${TEST_RECEIVER_HOST:-}" ]; then
  TEST_RECEIVER_HOST=$(node -e "const s=require('dgram').createSocket('udp4');s.connect(53,'192.0.2.1',()=>{console.log(s.address().address);s.close()})" 2>/dev/null)
fi
export TEST_RECEIVER_HOST=${TEST_RECEIVER_HOST:-host.docker.internal}
echo "Test receivers listen on $TEST_RECEIVER_HOST"
# Some tests send email themselves: to the same Mailpit as the app
export SMTP_HOST=localhost SMTP_PORT=1026
export MAILPIT_URL=http://localhost:8026 TEST_BASE_URL=http://localhost:3100 TEST_TRACKER_URL=http://localhost:3200 \
  TEST_API_URL=http://localhost:3300 TEST_SIM_URL=http://127.0.0.1:4010
STEPS=${STEPS:-up firstrun api e2e worker down}
compose() { docker compose -f docker-compose.images.yml --env-file "$ENV_FILE" "$@"; }
status=0
run() { echo "::group::$*"; "$@"; local r=$?; echo "::endgroup::"; [ $r -eq 0 ] || { echo "FAILED ($r): $*"; status=1; }; }

for step in $STEPS; do case $step in
  up)
    compose down -v --remove-orphans >/dev/null 2>&1
    rm -rf .data/images && mkdir -p .data/images/documents .data/images/creatives
    chmod 777 .data/images/documents .data/images/creatives # the app runs as its own user
    compose up -d --wait || { compose logs; exit 1; }
    ;;
  firstrun)
    # The first admin, made with the command the web image ships, then signed in through the browser
    email="first-admin-$(date +%s)@images.test"
    out=$(compose exec -T web node apps/web/cli/create-admin.mjs --email "$email" --name "First Admin" 2>&1)
    echo "$out"
    if echo "$out" | grep -q 'The invitation email was sent.'; then
      run bash -c "cd apps/web && FIRST_ADMIN_EMAIL='$email' npx playwright test tests/e2e/first-run.spec.ts"
    else echo "FAILED: create-admin did not send the invitation"; status=1; fi
    ;;
  api)
    for p in packages/ingest packages/ops packages/mail packages/stats apps/api apps/connector apps/tracker apps/web; do
      run bash -c "cd $p && npx vitest run --project api"
    done
    ;;
  e2e)
    run bash -c "cd apps/web && npx playwright test ${E2E_ARGS:-}" # E2E_ARGS: e.g. one spec file
    ;;
  worker)
    # The built worker, started after the other tests (they expect no worker running)
    compose --profile worker up -d --wait worker || { compose logs worker; status=1; }
    run bash -c "cd apps/web && WITH_WORKER=1 npx vitest run --project api -t 'real worker' \
      tests/api/payouts.test.ts tests/api/identity-worker.test.ts tests/api/loyalty.test.ts \
      tests/api/competitions.test.ts tests/api/friends.test.ts tests/api/partner-comms.test.ts"
    ;;
  logs) compose logs --no-color ;;
  down) compose --profile worker down -v --remove-orphans ;;
esac; done
exit $status
