# The database image of a deployment (step 5.8): Postgres 17 with the backup and restore scripts
# inside, so a deployment needs no files from this repository on the server (Coolify, RUNBOOK
# part 8). The same image runs the database, the nightly backup and a restore.
#
#   docker build -f deploy/backup/Dockerfile -t fb-affiliates-postgres .
#
# BACKUP_TOOLS: what BACKUP_COPY_COMMAND may use to copy the backups away (restic, BSD-2-Clause;
# rclone, MIT). Leave it empty for a build that downloads nothing (local tests).
FROM postgres:17-alpine
ARG BACKUP_TOOLS="restic rclone"
RUN if [ -n "$BACKUP_TOOLS" ]; then apk add --no-cache $BACKUP_TOOLS; fi
COPY deploy/backup/backup.sh deploy/backup/restore.sh deploy/backup/allow-replication.sh /scripts/
# A new database lets the backup service connect for full copies
COPY deploy/backup/allow-replication.sh /docker-entrypoint-initdb.d/50-allow-replication.sh
