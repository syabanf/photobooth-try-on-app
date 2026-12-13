#!/bin/sh
# Daily copy of Dusun Bambu's database: every sale, refund, shift, account and setting. The backup
# service in docker-compose.yml runs it. A booth switched off at night gets its copy in the morning.
#
# Copy deploy/backups off the booth computer too (a USB disk or another machine): a backup on the
# same disk does not survive the disk.
#
# Restore:
#
#   docker compose exec -T db pg_restore -U booth -d dusunbambu --clean --if-exists < backups/<file>.dump
set -eu
cd /backups
while true; do
  file="dusunbambu-$(date +%Y%m%d).dump"
  if [ ! -f "$file" ]; then
    if pg_dump --format=custom > "$file.partial"; then
      mv "$file.partial" "$file"
      echo "Saved $file ($(du -h "$file" | cut -f1))"
      ls -1t dusunbambu-*.dump | tail -n +"$((BACKUP_KEEP + 1))" | xargs -r rm --
    else
      echo "Backup failed, trying again in an hour" >&2
    fi
  fi
  sleep 3600
done
