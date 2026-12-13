#!/usr/bin/env python3
"""Ubuntu 桌面美化设置 —— 独立 GTK4 / libadwaita 设置应用。

用于调整 GNOME Shell 扩展 ubuntu-desktop-beautify@qiansenwei 的顶部状态气泡外观，
以及 Ubuntu Dock 的位置与液态玻璃参数。全部数值直接写入 GSettings。
"""

import sys
import os

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Adw', '1')

from gi.repository import Gio, GLib, Gtk, Adw  # noqa: E402


APP_ID = 'org.gnome.shell.extensions.ubuntu-desktop-beautify.Settings'
SCHEMA_ID = 'org.gnome.shell.extensions.ubuntu-desktop-beautify'
DTD_SCHEMA_ID = 'org.gnome.shell.extensions.dash-to-dock'

RESET_KEYS = [
    'bubble-scale',
    'corner-radius',
    'group-spacing',
    'glass-tint',
    'dock-glass',
    'dock-padding',
    'dock-spacing',
    'dock-bottom-margin',
    'dock-width',
    'panel-glass',
    'panel-glass-tint',
    'panel-glass-radius',
    'panel-glass-edge',
    'panel-glass-blur',
    'window-glass',
    'window-glass-opacity',
    'window-glass-radius',
    'window-glass-liquid',
    'blur',
    'top-offset',
    'hide-panel-clock',
]


def _settings_from_schema_dir(schema_dir):
    """从指定目录加载 schema，成功则返回 Gio.Settings，否则 None。"""
    try:
        source = Gio.SettingsSchemaSource.new_from_directory(
            schema_dir, None, True)
    except GLib.Error:
        return None
    if source is None:
        return None
    schema = source.lookup(SCHEMA_ID, True)
    if schema is None:
        return None
    return Gio.Settings.new_full(schema, None, None)


def load_extension_settings():
    """加载本扩展的 GSettings；失败返回 None。"""
    try:
        return Gio.Settings.new(SCHEMA_ID)
    except GLib.Error:
        pass

    home = os.path.expanduser('~')
    candidates = [
        os.path.join(home, '.local', 'share', 'gnome-shell', 'extensions',
                     'ubuntu-desktop-beautify@qiansenwei', 'schemas'),
        os.path.join(home, '.local', 'share', 'glib-2.0', 'schemas'),
    ]
    for schema_dir in candidates:
        if not os.path.isdir(schema_dir):
            continue
        settings = _settings_from_schema_dir(schema_dir)
        if settings is not None:
            return settings
    return None


def load_dock_settings():
    """加载 Ubuntu Dock 的 GSettings；未安装则返回 None。"""
    try:
        return Gio.Settings.new(DTD_SCHEMA_ID)
    except GLib.Error:
        return None


def make_switch(group, settings, key, title, subtitle=None):
    row = Adw.SwitchRow(title=title, subtitle=subtitle)
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT)
    group.add(row)
    return row


def make_slider(group, settings, key, title, subtitle, lower, upper, step=1):
    """拖拽条行：滑杆 + 当前数值，与 GSettings 整型键双向同步。"""
    row = Adw.ActionRow(title=title, subtitle=subtitle)

    value_label = Gtk.Label(width_chars=3, xalign=1.0)
    value_label.add_css_class('dim-label')
    value_label.add_css_class('numeric')
    value_label.set_valign(Gtk.Align.CENTER)

    adjustment = Gtk.Adjustment(
        lower=lower,
        upper=upper,
        step_increment=step,
        page_increment=step * 2,
    )
    scale = Gtk.Scale(
        orientation=Gtk.Orientation.HORIZONTAL,
        adjustment=adjustment,
        draw_value=False,
        digits=0,
        width_request=180,
    )
    scale.set_valign(Gtk.Align.CENTER)

    def show_value(value):
        value_label.set_text(str(int(round(value))))

    value = settings.get_int(key)
    scale.set_value(value)
    show_value(value)

    syncing = False

    def on_value_changed(scale_widget):
        nonlocal syncing
        if syncing:
            return
        value = int(round(scale_widget.get_value()))
        show_value(value)
        if settings.get_int(key) != value:
            settings.set_int(key, value)

    def on_setting_changed(setting, changed_key):
        nonlocal syncing
        value = setting.get_int(changed_key)
        show_value(value)
        if int(round(scale.get_value())) != value:
            syncing = True
            scale.set_value(value)
            syncing = False

    scale.connect('value-changed', on_value_changed)
    settings.connect(f'changed::{key}', on_setting_changed)

    row.add_suffix(scale)
    row.add_suffix(value_label)
    group.add(row)
    return row


def make_combo(group, settings, key, title, subtitle, labels, values):
    """下拉框行：labels 与 values 一一对应，和 GSettings 字符串键双向同步。"""
    row = Adw.ComboRow(title=title, subtitle=subtitle)
    model = Gtk.StringList()
    for label in labels:
        model.append(label)
    row.set_model(model)

    def sync_from_settings(setting, changed_key):
        value = setting.get_string(changed_key)
        if value in values:
            index = values.index(value)
            if row.get_selected() != index:
                row.set_selected(index)

    def on_selected(changed_row, _pspec):
        index = changed_row.get_selected()
        if 0 <= index < len(values):
            value = values[index]
            if settings.get_string(key) != value:
                settings.set_string(key, value)

    sync_from_settings(settings, key)
    row.connect('notify::selected', on_selected)
    settings.connect(f'changed::{key}', sync_from_settings)
    group.add(row)
    return row


def bind_sensitive(row, settings, key, invert=False):
    """让 row 的 sensitive 跟随一个布尔键；invert=True 表示取反。"""
    def update(*_args):
        value = settings.get_boolean(key)
        row.set_sensitive(not value if invert else value)

    settings.connect(f'changed::{key}', update)
    update()


class SettingsWindow(Adw.ApplicationWindow):
    def __init__(self, app, settings, dock_settings):
        super().__init__(
            application=app,
            title='Ubuntu 桌面美化设置',
            default_width=520,
            default_height=720,
        )
        Gtk.Window.set_default_icon_name('ubuntu-desktop-beautify-settings')

        if settings is None:
            self.set_content(Adw.StatusPage(
                title='找不到扩展设置',
                description='请先在扩展目录运行 ./install.sh，再重新打开本应用。',
                icon_name='dialog-warning-symbolic',
            ))
            return

        page = Adw.PreferencesPage()

        # 1. 顶部气泡
        top_group = Adw.PreferencesGroup(
            title='顶部气泡',
            description='只影响屏幕顶部的状态气泡。',
        )
        page.add(top_group)
        make_slider(top_group, settings, 'bubble-scale', '气泡大小',
                  '百分比，100 = 原始大小', 70, 200, step=5)
        make_slider(top_group, settings, 'group-spacing', '气泡间距',
                  '像素', 0, 30)
        make_slider(top_group, settings, 'top-offset', '顶部距离',
                  '像素', 0, 80)
        make_switch(top_group, settings, 'hide-panel-clock', '隐藏顶栏时钟',
                    '顶栏展开时隐藏系统时钟，避免和气泡重复')

        # 2. 玻璃样式
        glass_group = Adw.PreferencesGroup(
            title='玻璃样式',
            description='顶部气泡与 Dock 共用这套参数，改完两边同时生效。',
        )
        page.add(glass_group)
        make_slider(glass_group, settings, 'corner-radius', '圆角',
                  '占气泡高度的百分比，50 = 完全胶囊', 0, 50, step=5)
        make_slider(glass_group, settings, 'glass-tint', '玻璃浓度',
                  '百分比，0 = 最透明', 0, 40)
        make_switch(glass_group, settings, 'blur', '磨砂模糊',
                    '在玻璃背后做背景模糊')

        # 3. Dock
        dock_group = Adw.PreferencesGroup(
            title='Dock',
            description='底部 Ubuntu Dock 的液态玻璃；留白处（图标以外）右键也能打开本应用。',
        )
        page.add(dock_group)
        make_switch(dock_group, settings, 'dock-glass', 'Dock 玻璃背景',
                    '让 Dock 使用同样的气泡玻璃样式')
        make_slider(dock_group, settings, 'dock-padding', 'Dock 留白',
                  '图标四周额外留白，像素；调大 Dock 会整体变高变宽', 0, 40)
        make_slider(dock_group, settings, 'dock-spacing', 'Dock 图标间距',
                  '图标之间的额外间距，像素', 0, 40)
        make_slider(dock_group, settings, 'dock-bottom-margin', 'Dock 下边距',
                  'Dock 与屏幕底边的距离，像素', 0, 40)
        width_row = make_slider(dock_group, settings, 'dock-width', 'Dock 宽度',
                              '图标行左右各额外加宽，像素；玻璃背景同步变宽', 0, 200, step=5)
        if dock_settings is not None:
            make_combo(dock_group, dock_settings, 'dock-position', 'Dock 位置',
                       '选择 Dock 显示在屏幕的哪一侧',
                       ['左侧', '右侧', '底部', '顶部'],
                       ['LEFT', 'RIGHT', 'BOTTOM', 'TOP'])
            center_row = make_switch(dock_group, dock_settings, 'always-center-icons',
                                     '图标居中',
                                     '图标在 Dock 中居中排列（Dock 铺满屏幕边缘时生效）')
            make_switch(dock_group, dock_settings, 'extend-height',
                        '铺满屏幕',
                        'Dock 占满整条屏幕边缘；关闭后是居中的悬浮条，「Dock 宽度」才生效')
            bind_sensitive(center_row, dock_settings, 'extend-height', invert=False)
            bind_sensitive(width_row, dock_settings, 'extend-height', invert=True)
            make_slider(dock_group, dock_settings, 'dash-max-icon-size',
                      'Dock 图标大小',
                      'Ubuntu Dock 图标尺寸（像素）；调大后 Dock 整体变高',
                      16, 64, step=4)
        else:
            dock_group.add(Adw.ActionRow(
                title='Dock 位置',
                subtitle='未检测到 Ubuntu Dock，无法调整',
            ))
            dock_group.add(Adw.ActionRow(
                title='图标居中',
                subtitle='未检测到 Ubuntu Dock，无法调整',
            ))
            dock_group.add(Adw.ActionRow(
                title='Dock 图标大小',
                subtitle='未检测到 Ubuntu Dock，无法调整',
            ))

        # 4. 面板液态玻璃
        panel_group = Adw.PreferencesGroup(
            title='面板液态玻璃',
            description='让 GNOME 顶栏背景也使用液态玻璃；参数与气泡、Dock 完全独立。',
        )
        page.add(panel_group)
        make_switch(panel_group, settings, 'panel-glass', '启用面板玻璃',
                    '顶栏变为液态玻璃，窗口内容会透过顶栏显示')
        tint_row = make_slider(panel_group, settings, 'panel-glass-tint',
                               '染色浓度', '百分比，0 = 最透明', 0, 40)
        radius_row = make_slider(panel_group, settings, 'panel-glass-radius',
                                 '圆角', '占面板高度的百分比，0 = 直角', 0, 50, step=5)
        edge_row = make_slider(panel_group, settings, 'panel-glass-edge',
                               '边缘折射', '折射带厚度，像素', 2, 30)
        blur_row = make_slider(panel_group, settings, 'panel-glass-blur',
                               '模糊强度', '背景模糊半径，0 = 不模糊', 0, 20)
        for row in (tint_row, radius_row, edge_row, blur_row):
            bind_sensitive(row, settings, 'panel-glass')

        # 5. 窗口液态玻璃
        window_group = Adw.PreferencesGroup(
            title='窗口液态玻璃',
            description='让应用窗口背景也变成半透明液态玻璃；参数独立于面板与 Dock。',
        )
        page.add(window_group)
        make_switch(window_group, settings, 'window-glass', '启用窗口玻璃',
                    '所有应用窗口变为半透明液态玻璃（含聚焦窗口）')
        make_switch(window_group, settings, 'window-glass-liquid', '液态折射',
                    '开启使用折射+噪点管线；关闭则用普通磨砂模糊')
        opacity_row = make_slider(window_group, settings, 'window-glass-opacity',
                                  '不透明度', '百分比；越低窗口越透明', 40, 100)
        window_radius_row = make_slider(window_group, settings, 'window-glass-radius',
                                        '窗口圆角', '像素', 0, 30)
        for row in (opacity_row, window_radius_row):
            bind_sensitive(row, settings, 'window-glass')

        # 6. 显示内容
        content_group = Adw.PreferencesGroup(title='显示内容')
        page.add(content_group)
        make_switch(content_group, settings, 'show-clock', '显示时间')
        make_switch(content_group, settings, 'show-cpu', 'CPU')
        make_switch(content_group, settings, 'show-mem', '内存')
        make_switch(content_group, settings, 'show-temp', '温度')
        make_switch(content_group, settings, 'show-net', '网速')
        make_slider(content_group, settings, 'stats-interval', '刷新间隔',
                  '秒', 1, 10)
        make_switch(content_group, settings, 'hide-vitals-panel',
                    '隐藏 Vitals 面板项',
                    '气泡已显示性能数据时，可隐藏顶栏的 Vitals 数字')

        # 7. 恢复默认
        reset_group = Adw.PreferencesGroup()
        page.add(reset_group)
        reset_row = Adw.ActionRow(title='恢复默认外观')
        reset_button = Gtk.Button(label='恢复')
        reset_button.set_valign(Gtk.Align.CENTER)
        reset_button.connect('clicked', self._on_reset_clicked, settings)
        reset_row.add_suffix(reset_button)
        reset_group.add(reset_row)

        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(Adw.HeaderBar())
        toolbar.set_content(page)
        self.set_content(toolbar)

    @staticmethod
    def _on_reset_clicked(_button, settings):
        for key in RESET_KEYS:
            settings.reset(key)


class Application(Adw.Application):
    def __init__(self):
        GLib.set_prgname('ubuntu-desktop-beautify-settings')
        super().__init__(application_id=APP_ID)
        self._window = None

    def do_activate(self):
        if self._window is None:
            self._window = SettingsWindow(
                self, load_extension_settings(), load_dock_settings())
        self._window.present()


if __name__ == '__main__':
    raise SystemExit(Application().run(sys.argv))
