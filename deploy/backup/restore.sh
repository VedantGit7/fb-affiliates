#!/bin/sh
# Brings the database back from the backups onto an empty server (step 5.4, RUNBOOK part 4).
#
# Runs in the postgres:17-alpine image as the container's command, with:
#   /backups             the backups, fetched back from where they were copied (read-only is fine)
#   PGDATA               an EMPTY data folder (default /var/lib/postgresql/data); it refuses any other
#   RESTORE_TO           latest (default: everything in the change log), a moment such as
#                        "2026-12-25 09:30:00+00", or name:<restore point>
#   RESTORE_FILES_TO     optional: a folder to unpack the documents and creatives into
#   BACKUP_DIR           default /backups
#   RESTORE_THEN         stop: once the database is open, stop it cleanly and remove the restore's
#                        settings, so the server's own database service takes over (with its
#                        backups on); otherwise it keeps running (a restore drill).
#                        It gives up after RESTORE_WAIT_MINUTES (default 240)
#
# Any arguments are the database's command (default: postgres), e.g. its -c settings.
# It unpacks the newest full copy made before RESTORE_TO, replays the change log up to that moment,
# and then starts the database as a normal one. It does not copy its own change log anywhere
# (archive_mode off): turn the backups on again for the new server once it is the one in use.
# The time each part took is printed.
set -eu

BACKUP_DIR=${BACKUP_DIR:-/backups}
PGDATA=${PGDATA:-/var/lib/postgresql/data}
RESTORE_TO=${RESTORE_TO:-latest}
RESTORE_FILES_TO=${RESTORE_FILES_TO:-}
RESTORE_THEN=${RESTORE_THEN:-}
export PGDATA
[ $# -gt 0 ] || set -- postgres

say() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) restore: $*"; }
t0=$(date +%s)

if [ -s "$PGDATA/PG_VERSION" ]; then
  [ "$RESTORE_THEN" = stop ] && { say "$PGDATA already holds a database: nothing restored"; exit 1; }
  # Started again after it was restored: just run the database
  exec docker-entrypoint.sh "$@"
fi
if [ -n "$(ls -A "$PGDATA" 2>/dev/null)" ]; then
  say "$PGDATA is not empty: a restore goes onto an empty server only"
  exit 1
fi

# The stamp of a moment, to compare with the copies' names (20261225T093000Z)
case "$RESTORE_TO" in
latest | name:*) limit=99999999T999999Z ;;
*) limit=$(date -u -d "$(echo "$RESTORE_TO" | sed 's/+00$//; s/Z$//')" +%Y%m%dT%H%M%SZ) ;;
esac
base=$(ls -1 "$BACKUP_DIR/base" | grep -v '\.part$' | sort | awk -v l="$limit" '$0 <= l' | tail -1)
[ -n "$base" ] || { say "no full copy made before $RESTORE_TO in $BACKUP_DIR/base"; exit 1; }

say "unpacking the full copy $base"
mkdir -p "$PGDATA"
tar -xzf "$BACKUP_DIR/base/$base/base.tar.gz" -C "$PGDATA"
t1=$(date +%s)
say "unpacked in $((t1 - t0))s; the change log follows up to: $RESTORE_TO"

{
  echo "# Written by restore.sh"
  echo "restore_command = 'gunzip -c $BACKUP_DIR/wal/%f.gz > %p'"
  echo "recovery_target_action = 'promote'"
  echo "recovery_target_timeline = 'latest'"
  case "$RESTORE_TO" in
  latest) ;;
  name:*) echo "recovery_target_name = '${RESTORE_TO#name:}'" ;;
  *) echo "recovery_target_time = '$RESTORE_TO'" ;;
  esac
  # A restored server does not write into the old server's backups
  echo "archive_mode = off"
} >>"$PGDATA/postgresql.auto.conf"
touch "$PGDATA/recovery.signal"
chown -R postgres:postgres "$PGDATA"
chmod 700 "$PGDATA"

if [ -n "$RESTORE_FILES_TO" ]; then
  files=$(ls -1 "$BACKUP_DIR/files" 2>/dev/null | grep '\.tar\.gz$' | sort | awk -v l="$limit.tar.gz" '$0 <= l' | tail -1)
  if [ -n "$files" ]; then
    say "unpacking the files of $files into $RESTORE_FILES_TO"
    mkdir -p "$RESTORE_FILES_TO"
    tar -xzf "$BACKUP_DIR/files/$files" -C "$RESTORE_FILES_TO"
  else
    say "no copy of the files before $RESTORE_TO"
  fi
fi

say "starting the database: it replays the change log, then opens (see 'redo done' and 'ready to accept connections')"
[ "$RESTORE_THEN" = stop ] || exec docker-entrypoint.sh "$@"

docker-entrypoint.sh "$@" &
pid=$!
state() { gosu postgres pg_controldata "$PGDATA" | sed -n 's/^Database cluster state: *//p'; }
RESTORE_WAIT_MINUTES=${RESTORE_WAIT_MINUTES:-240}
# Open = the database removed recovery.signal at the end of the replay, and it is in production
# (the full copy's own control file already says "in production", so that alone is not enough)
until [ ! -e "$PGDATA/recovery.signal" ] && [ "$(state)" = "in production" ]; do
  kill -0 $pid 2>/dev/null || { say "the database stopped before it was restored (see above)"; exit 1; }
  [ $(($(date +%s) - t0)) -lt $((RESTORE_WAIT_MINUTES * 60)) ] || {
    say "not open after $RESTORE_WAIT_MINUTES minutes (RESTORE_WAIT_MINUTES): stopping; see the database's lines above"
    gosu postgres pg_ctl -D "$PGDATA" stop -m fast -w >/dev/null 2>&1 || true
    exit 1
  }
  sleep 2
done
t2=$(date +%s)
say "the database is open after $((t2 - t0))s; stopping it so the server's own database service takes over"
gosu postgres pg_ctl -D "$PGDATA" stop -m fast -w >/dev/null
wait $pid 2>/dev/null || true
# The new timeline's history file was written while the change log was not copied: put it with
# the backups, or a later restore could not follow the change log past this restore
for h in "$PGDATA"/pg_wal/*.history; do
  [ -e "$h" ] || continue
  f="$BACKUP_DIR/wal/$(basename "$h").gz"
  [ -e "$f" ] || { gzip -c "$h" >"$f.part" && mv "$f.part" "$f" && chown postgres:postgres "$f"; } ||
    say "could not put $(basename "$h") with the backups: copy it into $BACKUP_DIR/wal by hand"
done
# The restore's own settings are not needed any more (the block it added at the end)
sed -i '/^# Written by restore.sh$/,$d' "$PGDATA/postgresql.auto.conf"
say "done in $(($(date +%s) - t0))s: start the database service as usual (with the backups overlay)"
