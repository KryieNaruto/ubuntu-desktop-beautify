#!/usr/bin/env bash
set -euo pipefail

DROPIN_DIR="${HOME}/.config/systemd/user/org.gnome.Shell@x11.service.d"
DROPIN="$DROPIN_DIR/ubuntu-desktop-beautify-restart.conf"

mkdir -p "$DROPIN_DIR"
printf '[Service]\nSuccessExitStatus=1 129 130 143\n' > "$DROPIN"
systemctl --user daemon-reload

MAINPID="$(systemctl --user show -p MainPID --value org.gnome.Shell@x11.service)"
if [[ -z "$MAINPID" || "$MAINPID" == "0" ]]; then
  echo "找不到 GNOME Shell 进程" >&2
  exit 1
fi

kill -HUP "$MAINPID"
sleep 6

rm -f "$DROPIN"
systemctl --user daemon-reload
echo "GNOME Shell 已重启"