#!/bin/sh
# Writes deploy/.env for docker compose: a random database password and this computer's address on
# the network. Run it once. An existing file stays as it is, since the password in it opens the data.
set -eu
cd "$(dirname "$0")"
if [ -f .env ]; then
  echo "deploy/.env is already there, nothing changed."
  exit 0
fi
case "$(uname -s)" in
  Darwin) ip=$(ipconfig getifaddr "$(route -n get default | awk '/interface:/ { print $2 }')") ;;
  *) ip=$(ip route get 1.1.1.1 | sed -nE 's/.* src ([0-9.]+).*/\1/p') ;;
esac
umask 077
{
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
  echo "# The address guests' phones open. Change it when this computer's address changes."
  echo "PHOTO_PUBLIC_ORIGIN=http://$ip:4180"
  if [ "$(uname -s)" = Darwin ]; then
    echo "# The second file prints through this Mac's own printers."
    echo "COMPOSE_FILE=docker-compose.yml:docker-compose.mac.yml"
  elif [ -d /dev/bus/usb ]; then
    echo "# The second file adds the USB printer and DSLR."
    echo "COMPOSE_FILE=docker-compose.yml:docker-compose.usb.yml"
  fi
} > .env
echo "Wrote deploy/.env for http://$ip:4180. Next: docker compose up -d --build"
