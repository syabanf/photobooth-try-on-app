#!/bin/sh
# Makes a certificate for the booth's address when deploy/certs has none. Tablets show a warning once;
# put a mkcert booth.crt and booth.key in deploy/certs to avoid it.
set -eu
certs=/etc/nginx/certs
[ -f "$certs/booth.crt" ] && [ -f "$certs/booth.key" ] && exit 0
host=$(echo "$PHOTO_PUBLIC_ORIGIN" | sed -E 's#^[a-z]+://##; s#[:/].*$##')
case "$host" in
  *[!0-9.]*) name="DNS:$host" ;;
  *) name="IP:$host" ;;
esac
openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=$host" -addext "subjectAltName=$name" \
  -keyout "$certs/booth.key" -out "$certs/booth.crt" 2>/dev/null
echo "Made a certificate for $host"
