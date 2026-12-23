#!/bin/sh
# Copia database e allegati in un unico archivio.
#   backup.sh            un backup adesso
#   backup.sh schedule   un backup al giorno all'ora BACKUP_TIME
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
UPLOADS_DIR="${UPLOADS_DIR:-/uploads}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
REMOTE_KEEP_DAYS="${BACKUP_REMOTE_KEEP_DAYS:-60}"

log() { echo "$(date '+%F %T') [BACKUP] $*"; }

# Copia esterna via SFTP (es. Hetzner Storage Box), solo se BACKUP_SFTP_HOST è impostato
remote() {
  export RCLONE_CONFIG=/dev/null RCLONE_CONFIG_OFFSITE_TYPE=sftp
  export RCLONE_CONFIG_OFFSITE_HOST="$BACKUP_SFTP_HOST"
  export RCLONE_CONFIG_OFFSITE_USER="${BACKUP_SFTP_USER:?manca BACKUP_SFTP_USER}"
  export RCLONE_CONFIG_OFFSITE_PORT="${BACKUP_SFTP_PORT:-22}"
  export RCLONE_CONFIG_OFFSITE_KEY_FILE="${BACKUP_SFTP_KEY_FILE:-/ssh/id_ed25519}"
  export RCLONE_CONFIG_OFFSITE_KNOWN_HOSTS_FILE="${BACKUP_SFTP_KNOWN_HOSTS:-/ssh/known_hosts}"
  export RCLONE_CONFIG_OFFSITE_SHELL_TYPE=none
  rclone "$@"
}

run_backup() {
  umask 077
  mkdir -p "$BACKUP_DIR"
  name="gisdesk-$(date +%Y%m%d-%H%M%S)"
  work="$BACKUP_DIR/.$name.tmp"
  trap 'rm -rf "$work"' EXIT
  mkdir "$work"

  pg_dump --format=custom --no-owner --file="$work/database.dump"
  pg_restore --list "$work/database.dump" > /dev/null
  tar -C "$UPLOADS_DIR" -cf "$work/uploads.tar" .
  tar -C "$work" -czf "$work/archive" database.dump uploads.tar
  tar -tzf "$work/archive" > /dev/null
  mv "$work/archive" "$BACKUP_DIR/$name.tar.gz"
  log "creato $name.tar.gz ($(du -h "$BACKUP_DIR/$name.tar.gz" | cut -f1))"

  if [ -n "${BACKUP_SFTP_HOST:-}" ]; then
    path="offsite:${BACKUP_SFTP_PATH:-gisdesk}"
    remote copyto "$BACKUP_DIR/$name.tar.gz" "$path/$name.tar.gz"
    log "copiato su $BACKUP_SFTP_HOST"
    remote delete "$path" --include 'gisdesk-*.tar.gz' --min-age "${REMOTE_KEEP_DAYS}d"
  fi

  # Si cancellano i vecchi solo dopo un backup riuscito
  find "$BACKUP_DIR" -maxdepth 1 -name 'gisdesk-*.tar.gz' -mtime "+$KEEP_DAYS" -delete
  date '+%F %T' > "$BACKUP_DIR/ultimo-backup-riuscito.txt"
}

if [ "${1:-}" != "schedule" ]; then
  run_backup
  exit
fi

log "attivo, ogni giorno alle ${BACKUP_TIME:=03:15}${BACKUP_SFTP_HOST:+, con copia su $BACKUP_SFTP_HOST}"
last=""
while true; do
  today=$(date +%F)
  if [ "$(date +%H:%M)" = "$BACKUP_TIME" ] && [ "$last" != "$today" ]; then
    last="$today"
    # Processo a parte: dentro "||" la shell ignorerebbe gli errori dei singoli passaggi
    sh "$0" || log "ERRORE: backup non riuscito, i precedenti restano"
  fi
  sleep 20
done
