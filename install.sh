#!/usr/bin/env bash
set -euo pipefail

UUID='ubuntu-desktop-beautify@qiansenwei'
SCHEMA_FILE='org.gnome.shell.extensions.ubuntu-desktop-beautify.gschema.xml'
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/$UUID"
DEST="${HOME}/.local/share/gnome-shell/extensions/$UUID"

mkdir -p "$DEST"
cp -a "$SRC/." "$DEST/"
glib-compile-schemas "$DEST/schemas"

mkdir -p "${HOME}/.local/share/glib-2.0/schemas"
cp -f "$SRC/schemas/$SCHEMA_FILE" "${HOME}/.local/share/glib-2.0/schemas/"
glib-compile-schemas "${HOME}/.local/share/glib-2.0/schemas"

# 安装独立设置应用（顶部气泡 + Dock 全部设置）
APP_SRC="$HERE/settings"
APP_DEST="${HOME}/.local/share/ubuntu-desktop-beautify-settings"
mkdir -p "$APP_DEST" "${HOME}/.local/bin" \
    "${HOME}/.local/share/applications" \
    "${HOME}/.local/share/icons/hicolor/scalable/apps"
install -m 644 "$APP_SRC/ubuntu_desktop_beautify_settings.py" "$APP_DEST/ubuntu_desktop_beautify_settings.py"
install -m 755 "$APP_SRC/ubuntu-desktop-beautify-settings" "$APP_DEST/ubuntu-desktop-beautify-settings"
ln -sf "$APP_DEST/ubuntu-desktop-beautify-settings" "${HOME}/.local/bin/ubuntu-desktop-beautify-settings"
install -m 644 "$APP_SRC/ubuntu-desktop-beautify-settings.svg" \
    "${HOME}/.local/share/icons/hicolor/scalable/apps/ubuntu-desktop-beautify-settings.svg"
sed "s|__EXEC__|${HOME}/.local/bin/ubuntu-desktop-beautify-settings|" \
    "$APP_SRC/ubuntu-desktop-beautify-settings.desktop" \
    > "${HOME}/.local/share/applications/ubuntu-desktop-beautify-settings.desktop"
chmod 644 "${HOME}/.local/share/applications/ubuntu-desktop-beautify-settings.desktop"
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "${HOME}/.local/share/applications" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

# 从旧版「状态气泡」自动迁移一次配置（仅当新路径还没有任何键时）
if command -v dconf >/dev/null 2>&1; then
    NEW_PATH='/org/gnome/shell/extensions/ubuntu-desktop-beautify/'
    OLD_PATH='/org/gnome/shell/extensions/status-bubbles/'
    if [[ -z "$(dconf list "$NEW_PATH" 2>/dev/null || true)" ]] \
        && [[ -n "$(dconf list "$OLD_PATH" 2>/dev/null || true)" ]]; then
        dconf dump "$OLD_PATH" | dconf load "$NEW_PATH" || true
        echo "已从旧版状态气泡迁移配置。"
    fi
fi

gnome-extensions enable "$UUID" 2>/dev/null || true

# 旧版同名扩展若还在，禁用以避免出现两套气泡
for old in status-bubbles@qiansenwei status-bubbles2@qiansenwei; do
    if gnome-extensions list 2>/dev/null | grep -qx "$old"; then
        gnome-extensions disable "$old" 2>/dev/null || true
        echo "已禁用旧扩展：$old"
    fi
done

echo "已安装到 $DEST；设置应用：ubuntu-desktop-beautify-settings（应用列表搜「Ubuntu 桌面美化设置」）；重启 GNOME Shell 后生效：$HERE/restart-shell.sh"