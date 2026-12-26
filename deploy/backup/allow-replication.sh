#!/bin/sh
# Lets the backup service make full copies (pg_basebackup asks for a "replication" connection,
# which the postgres image allows only from the database's own machine). Step 5.4.
#
# A new database runs it by itself (docker-compose.backup.yml puts it in /docker-entrypoint-initdb.d).
# On a database that already exists, run it once:
#   docker compose -f docker-compose.yml -f deploy/backup/docker-compose.backup.yml exec db sh /scripts/allow-replication.sh
# The password is still asked (scram-sha-256); nothing else changes.
hba="${PGDATA:-/var/lib/postgresql/data}/pg_hba.conf"
line="host replication all all scram-sha-256"
if grep -qxF "$line" "$hba"; then
  echo "allow-replication: already allowed"
else
  echo "$line" >>"$hba"
  echo "allow-replication: replication connections allowed with a password"
  # Applies at once on a running database (during the first start the server restarts anyway)
  psql -qAtX -U "${POSTGRES_USER:-postgres}" -d postgres -c "SELECT pg_reload_conf()" >/dev/null 2>&1 || true
fi
