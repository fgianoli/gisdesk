#!/bin/sh
# Ripristina database e allegati da un archivio creato da backup.sh. SOSTITUISCE i dati attuali.
#   restore.sh gisdesk-AAAAMMGG-HHMMSS.tar.gz --conferma
set -eu

archive="${BACKUP_DIR:-/backups}/$(basename "${1:?indicare il file da ripristinare}")"
uploads="${UPLOADS_DIR:-/uploads}"
[ -f "$archive" ] || { echo "File non trovato: $archive"; exit 1; }
if [ "${2:-}" != "--conferma" ]; then
  echo "Il ripristino cancella i dati attuali di $PGDATABASE. Per procedere aggiungi --conferma"
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -C "$work" -xzf "$archive"
pg_restore --list "$work/database.dump" > /dev/null
tar -tf "$work/uploads.tar" > /dev/null

# In un'unica transazione: se qualcosa non va il database resta com'era
export PGOPTIONS='--client-min-messages=warning'
pg_restore --file="$work/database.sql" --no-owner "$work/database.dump"
{
  echo 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
  grep -v '^CREATE SCHEMA public;$' "$work/database.sql"
} > "$work/restore.sql"
psql -v ON_ERROR_STOP=1 -q --single-transaction -f "$work/restore.sql" > /dev/null
# Gli allegati si aggiungono a quelli presenti: un file in più non dà problemi, uno in meno sì
tar -C "$uploads" -xf "$work/uploads.tar"
echo "Ripristino completato da $(basename "$archive")"
