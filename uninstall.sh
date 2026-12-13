#!/usr/bin/env bash
set -euo pipefail

UUID='ubuntu-desktop-beautify@qiansenwei'
DEST="${HOME}/.local/share/gnome-shell/extensions/$UUID"

gnome-extensions disable "$UUID" 2>/dev/null || true
rm -rf "$DEST"
rm -f "${HOME}/.local/share/glib-2.0/schemas/org.gnome.shell.extensions.ubuntu-desktop-beautify.gschema.xml"
glib-compile-schemas "${HOME}/.local/share/glib-2.0/schemas" 2>/dev/null || true

rm -rf "${HOME}/.local/share/ubuntu-desktop-beautify-settings"
rm -f "${HOME}/.local/bin/ubuntu-desktop-beautify-settings"
rm -f "${HOME}/.local/share/applications/ubuntu-desktop-beautify-settings.desktop"
rm -f "${HOME}/.local/share/icons/hicolor/scalable/apps/ubuntu-desktop-beautify-settings.svg"
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "${HOME}/.local/share/applications" >/dev/null 2>&1 || true
fi

echo "已卸载 $UUID"