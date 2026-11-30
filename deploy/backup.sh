#!/bin/sh
# Daily copy of Dusun Bambu's database: every sale, refund, shift, account and setting.
# Keeps the newest 14 files. Run it from cron on the booth computer, for example:
#
#   15 23 * * *  /opt/dusun-bambu/deploy/backup.sh >> /var/log/dusun-bambu-backup.log 2>&1
#
# Copy the backups folder off the booth computer too (a USB disk or another machine): a backup
# on the same disk does not survive the disk.
#
# Restore into an empty database:
#
#   docker compose exec -T db pg_restore -U booth -d dusunbambu --clean --if-exists < backups/<file>.dump

set -eu
cd "$(dirname "$0")"
dir="${BACKUP_DIR:-./backups}"
keep="${BACKUP_KEEP:-14}"
mkdir -p "$dir"
file="$dir/dusunbambu-$(date +%Y%m%d-%H%M).dump"
docker compose exec -T db pg_dump -U booth -d dusunbambu --format=custom > "$file.partial"
mv "$file.partial" "$file"
echo "Saved $file ($(du -h "$file" | cut -f1))"
ls -1t "$dir"/dusunbambu-*.dump | tail -n +"$((keep + 1))" | xargs -r rm --
