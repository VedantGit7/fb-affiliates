#!/bin/sh
# Backups of the database and the files (step 5.4, RUNBOOK part 4).
#
# Runs in the postgres:17-alpine image, which has every tool it needs (pg_basebackup, psql,
# pg_archivecleanup, pg_dump, tar, gzip). What it keeps, under BACKUP_DIR (default /backups):
#   wal/            every finished part of the database's change log, copied there by the
#                   database itself (archive_command, see docker-compose.backup.yml), so the
#                   database can be brought back to any moment, not only to last night
#   base/<stamp>/   a full copy of the database (pg_basebackup), once a night
#   files/<stamp>.tar.gz   the partners' documents (already encrypted) and the creatives
#   text/<stamp>.sql.gz    a second, readable copy of the whole database (pg_dump, plain SQL),
#                   once a night: smaller, opens without Postgres, and does not depend on the
#                   full copy or the change log. It holds personal data like the rest: it leaves
#                   the server only encrypted (BACKUP_COPY_COMMAND, e.g. restic)
# and it copies all of it away from the server with BACKUP_COPY_COMMAND.
#
# Settings:
#   DATABASE_URL           the database (the user needs the REPLICATION right)
#   BACKUP_DIR             default /backups
#   BACKUP_FILES           folders to copy, separated by spaces (default: /files/documents /files/creatives)
#   BACKUP_KEEP_DAYS       full copies kept (default 14); older ones and the change log before the
#                          oldest kept copy are deleted. Copies away are kept by the storage's own rules.
#   BACKUP_HOUR_UTC        hour of the nightly copy (default 1)
#   BACKUP_TEXT_KEEP_DAYS  readable copies kept (default 30); 0 turns them off
#   BACKUP_COPY_COMMAND    copies BACKUP_DIR away from the server, e.g. an rclone or restic command;
#                          run after each full copy and every BACKUP_COPY_MINUTES (default 5)
#   BACKUP_PRUNE_COMMAND   removes old copies away from the server, e.g. restic forget --prune;
#                          run after the nightly copy has gone away, on BACKUP_PRUNE_WEEKDAY
#                          (1 Monday … 7 Sunday, default 7; "daily" every night). A failure is
#                          logged and tried again next time: the backup itself has worked.
#   DATABASE_BACKUPS       "managed" when the database provider keeps the database's backups:
#                          then only the files (and the readable copy) are made here
#
# Commands:
#   backup.sh now      one full copy now (database and files), then copy away
#   backup.sh copy     only copy away
#   backup.sh prune    only remove old copies away from the server (BACKUP_PRUNE_COMMAND)
#   backup.sh run      the service: a full copy every night at BACKUP_HOUR_UTC, copy away every few minutes
#   backup.sh list     what is kept here
#
# After each full copy it writes to System health (the "job:backup" row): when it worked, how big,
# whether it was copied away, or why it failed. Secrets are never printed.
set -eu

BACKUP_DIR=${BACKUP_DIR:-/backups}
BACKUP_FILES=${BACKUP_FILES:-/files/documents /files/creatives}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
BACKUP_HOUR_UTC=${BACKUP_HOUR_UTC:-1}
BACKUP_TEXT_KEEP_DAYS=${BACKUP_TEXT_KEEP_DAYS:-30}
BACKUP_COPY_MINUTES=${BACKUP_COPY_MINUTES:-5}
BACKUP_COPY_COMMAND=${BACKUP_COPY_COMMAND:-}
BACKUP_PRUNE_COMMAND=${BACKUP_PRUNE_COMMAND:-}
BACKUP_PRUNE_WEEKDAY=${BACKUP_PRUNE_WEEKDAY:-7}
DATABASE_BACKUPS=${DATABASE_BACKUPS:-}
: "${DATABASE_URL:?set DATABASE_URL}"
# Prisma's extra options (?schema=…, ?connection_limit=…) are not for psql
DB=${DATABASE_URL%%\?*}

say() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) backup: $*"; }

# One quoted SQL string, for the error text
sql_text() { printf "'%s'" "$(printf '%s' "$1" | head -c 400 | tr '\n' ' ' | sed "s/'/''/g")"; }

# Tells System health. $1 ok|failed, $2 seconds, $3 size or the error, $4 copied away true|false
record() {
  if [ "$1" = ok ]; then
    info="{\"size\": \"$3\", \"away\": $4}"
    set_sql="last_ok_at = now(), failures = 0, duration_ms = $2 * 1000, info = '$info'::jsonb"
    values="now(), 0, NULL, NULL, $2 * 1000, '$info'::jsonb"
  else
    set_sql="last_error_at = now(), last_error = $(sql_text "$3"), failures = system_heartbeats.failures + 1, duration_ms = $2 * 1000"
    values="NULL, 1, now(), $(sql_text "$3"), $2 * 1000, '{}'::jsonb"
  fi
  psql "$DB" -qAtX -v ON_ERROR_STOP=1 -c "
    INSERT INTO system_heartbeats (key, kind, name, started_at, last_at, every_seconds,
                                   last_ok_at, failures, last_error_at, last_error, duration_ms, info)
    VALUES ('job:backup', 'JOB', 'backup', now() - make_interval(secs => $2), now(), 86400, $values)
    ON CONFLICT (key) DO UPDATE SET last_at = now(), started_at = EXCLUDED.started_at,
                                    every_seconds = 86400, $set_sql" >/dev/null ||
    say "could not write to System health (the database may be away)"
}

copy_away() {
  [ -n "$BACKUP_COPY_COMMAND" ] || return 1
  # The command is the install's own choice of tool; it may read BACKUP_DIR
  BACKUP_DIR=$BACKUP_DIR sh -c "$BACKUP_COPY_COMMAND"
}

prune_away() {
  [ -n "$BACKUP_PRUNE_COMMAND" ] || return 1
  BACKUP_DIR=$BACKUP_DIR sh -c "$BACKUP_PRUNE_COMMAND"
}

# After the nightly copy has gone away: on the chosen day, old copies away are removed, so the
# storage does not grow for ever (its own rules may keep removed ones a while longer)
prune_away_today() {
  [ -n "$BACKUP_PRUNE_COMMAND" ] || return 0
  [ "$BACKUP_PRUNE_WEEKDAY" = daily ] || [ "$(date -u +%u)" = "$BACKUP_PRUNE_WEEKDAY" ] || return 0
  say "removing old copies away from the server"
  prune_away || say "removing old copies away failed; tried again next time"
}

prune() {
  # Full copies older than BACKUP_KEEP_DAYS, but always the newest one
  newest=$(ls -1 "$BACKUP_DIR/base" 2>/dev/null | sort | tail -1)
  find "$BACKUP_DIR/base" -mindepth 1 -maxdepth 1 -type d -mtime "+$BACKUP_KEEP_DAYS" 2>/dev/null |
    while read -r d; do [ "$(basename "$d")" = "$newest" ] || { say "deleting the old full copy $(basename "$d")"; rm -rf "$d"; }; done
  find "$BACKUP_DIR/files" -name '*.tar.gz' -mtime "+$BACKUP_KEEP_DAYS" -delete 2>/dev/null || true
  # Readable copies by their own count of days, always keeping the newest
  newest_text=$(ls -1 "$BACKUP_DIR/text" 2>/dev/null | grep '\.sql\.gz$' | sort | tail -1)
  find "$BACKUP_DIR/text" -name '*.sql.gz' -mtime "+$BACKUP_TEXT_KEEP_DAYS" 2>/dev/null |
    while read -r f; do [ "$(basename "$f")" = "$newest_text" ] || rm -f "$f"; done
  # The change log from before the oldest kept full copy is no longer needed
  oldest=$(ls -1 "$BACKUP_DIR/base" 2>/dev/null | sort | head -1)
  if [ -n "$oldest" ] && [ -s "$BACKUP_DIR/base/$oldest/wal_start" ] && [ -d "$BACKUP_DIR/wal" ]; then
    pg_archivecleanup -x .gz "$BACKUP_DIR/wal" "$(cat "$BACKUP_DIR/base/$oldest/wal_start")"
  fi
}

full_copy() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  started=$(date +%s)
  mkdir -p "$BACKUP_DIR/base" "$BACKUP_DIR/files" "$BACKUP_DIR/wal" || return 1
  if [ "$DATABASE_BACKUPS" != managed ]; then
    say "full copy of the database: $stamp"
    dir="$BACKUP_DIR/base/$stamp.part"
    rm -rf "$dir"
    # The change log from here on is needed to bring this copy back
    start=$(psql "$DB" -qAtX -v ON_ERROR_STOP=1 -c "SELECT pg_walfile_name(pg_current_wal_lsn())") || return 1
    # -X none: the change log comes from the archive (wal/), which the database fills itself
    pg_basebackup -d "$DB" -D "$dir" -Ft -z -X none --checkpoint=fast --label "fb-$stamp" || return 1
    gzip -t "$dir/base.tar.gz" || return 1
    echo "$start" >"$dir/wal_start"
    mv "$dir" "$BACKUP_DIR/base/$stamp" || return 1
  fi
  # The readable copy: every table, as SQL that any Postgres 17 or later can load into an empty database
  if [ "$BACKUP_TEXT_KEEP_DAYS" != 0 ]; then
    say "readable copy of the database: $stamp"
    mkdir -p "$BACKUP_DIR/text" || return 1
    out="$BACKUP_DIR/text/$stamp.sql.gz"
    pg_dump -d "$DB" --no-owner --no-privileges | gzip -9 >"$out.part" || return 1
    gzip -t "$out.part" || return 1
    # pg_dump writes this last line only when it finished
    gzip -dc "$out.part" | tail -5 | grep -q 'PostgreSQL database dump complete' ||
      { echo "the readable copy is incomplete" >&2; return 1; }
    mv "$out.part" "$out" || return 1
  fi
  # Documents and creatives: a folder that is not there is skipped (FILE_STORAGE=s3 keeps them in the bucket)
  # Each folder by its own name (documents/…, creatives/…)
  here=""
  set --
  for f in $BACKUP_FILES; do
    [ -d "$f" ] || continue
    here="$here $f"
    set -- "$@" -C "$(dirname "$f")" "$(basename "$f")"
  done
  if [ -n "$here" ]; then
    say "copy of the files:$here"
    tar -czf "$BACKUP_DIR/files/$stamp.tar.gz.part" "$@" || return 1
    mv "$BACKUP_DIR/files/$stamp.tar.gz.part" "$BACKUP_DIR/files/$stamp.tar.gz" || return 1
  fi
  prune || return 1
  away=false
  if copy_away; then away=true; else [ -z "$BACKUP_COPY_COMMAND" ] || { say "copying away failed"; return 1; }; fi
  [ "$away" = false ] || prune_away_today
  size=$(du -sh "$BACKUP_DIR" | cut -f1)
  seconds=$(($(date +%s) - started))
  say "done in ${seconds}s; $size kept here; copied away: $away"
  record ok "$seconds" "$size" "$away"
}

now_or_fail() {
  started=$(date +%s)
  err=$(mktemp)
  if full_copy 2>"$err"; then
    cat "$err" >&2
    rm -f "$err"
    return 0
  fi
  cat "$err" >&2
  msg=$(grep -v '^\s*$' "$err" | tail -1)
  rm -f "$err"
  say "failed: ${msg:-unknown error}"
  record failed "$(($(date +%s) - started))" "${msg:-unknown error}" false
  return 1
}

case "${1:-run}" in
now) now_or_fail ;;
copy) copy_away || { say "BACKUP_COPY_COMMAND is not set"; exit 1; } ;;
prune) prune_away || { say "BACKUP_PRUNE_COMMAND is not set or failed"; exit 1; } ;;
list)
  echo "Full copies:"
  ls -1 "$BACKUP_DIR/base" 2>/dev/null | grep -v '\.part$' || true
  echo "Files:"
  ls -1 "$BACKUP_DIR/files" 2>/dev/null || true
  echo "Readable copies:"
  ls -1 "$BACKUP_DIR/text" 2>/dev/null | grep '\.sql\.gz$' || true
  echo "Change log parts: $(ls -1 "$BACKUP_DIR/wal" 2>/dev/null | wc -l)"
  du -sh "$BACKUP_DIR" 2>/dev/null || true
  ;;
run)
  say "started: a full copy every night at ${BACKUP_HOUR_UTC}:00 UTC, kept $BACKUP_KEEP_DAYS days; readable copies kept $BACKUP_TEXT_KEEP_DAYS days"
  [ -n "$BACKUP_COPY_COMMAND" ] || say "BACKUP_COPY_COMMAND is not set: the backups stay on this server only"
  # A first copy when there is none yet
  [ -n "$(ls -1 "$BACKUP_DIR/base" 2>/dev/null | grep -v '\.part$')" ] || [ "$DATABASE_BACKUPS" = managed ] || now_or_fail || true
  # The day of the newest copy (its stamp starts with the date): one copy a day
  done_day=$( (ls -1 "$BACKUP_DIR/base" "$BACKUP_DIR/files" 2>/dev/null || true) | grep -E '^[0-9]{8}T' | sort | tail -1 | cut -c1-8)
  while :; do
    sleep 60
    day=$(date -u +%Y%m%d)
    hour=$(date -u +%H | sed 's/^0//')
    if [ "$day" != "$done_day" ] && [ "${hour:-0}" -ge "$BACKUP_HOUR_UTC" ]; then
      done_day=$day
      now_or_fail || true
    elif [ -n "$BACKUP_COPY_COMMAND" ] && [ $(($(date +%s) / 60 % BACKUP_COPY_MINUTES)) -eq 0 ]; then
      copy_away || say "copying away failed; tried again in $BACKUP_COPY_MINUTES minutes"
    fi
  done
  ;;
*)
  echo "usage: backup.sh now|copy|prune|run|list" >&2
  exit 2
  ;;
esac
