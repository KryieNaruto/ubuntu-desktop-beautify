import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class StatusBubblesPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        try {
            window.set_default_size(480, 560);
        } catch (e) {
            // 某些 libadwaita 版本不提供该 API，忽略即可
        }

        const page = new Adw.PreferencesPage({
            title: 'Ubuntu 桌面美化',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // 玻璃样式（顶部气泡与 Dock 共用同一套参数）
        const glass = new Adw.PreferencesGroup({
            title: '玻璃样式',
            description: '顶部气泡与 Dock 共用这套参数，改完两边同时生效。',
        });
        page.add(glass);

        glass.add(this._slider(settings, 'corner-radius', '圆角', '占气泡高度的百分比，50 = 完全胶囊', 0, 50, 5));
        glass.add(this._slider(settings, 'glass-tint', '玻璃浓度', '百分比，0 = 最透明', 0, 40, 1));
        glass.add(this._switch(settings, 'blur', '磨砂模糊', '在玻璃背后做背景模糊'));

        // Dock
        const dock = new Adw.PreferencesGroup({
            title: 'Dock',
            description: '底部 Ubuntu Dock 的液态玻璃背景；留白处（图标以外）右键可打开设置应用。',
        });
        page.add(dock);

        dock.add(this._switch(settings, 'dock-glass', 'Dock 玻璃背景', '让 Dock 使用同样的气泡玻璃样式'));
        dock.add(this._slider(settings, 'dock-padding', 'Dock 留白', '图标四周额外留白，像素；调大 Dock 会整体变高变宽', 0, 40, 1));
        dock.add(this._slider(settings, 'dock-spacing', 'Dock 图标间距', '图标之间的额外间距，像素', 0, 40, 1));
        dock.add(this._slider(settings, 'dock-bottom-margin', 'Dock 下边距', 'Dock 与屏幕底边的距离，像素', 0, 40, 1));
        dock.add(this._slider(settings, 'dock-width', 'Dock 宽度', '图标行左右各额外加宽，像素；需关闭「铺满屏幕」', 0, 200, 5));

        // Dock 图标大小来自 Ubuntu Dock（dash-to-dock）自己的 schema
        let dockSettings = null;
        try {
            dockSettings = Gio.Settings.new('org.gnome.shell.extensions.dash-to-dock');
        } catch (e) {
            dockSettings = null;
        }
        if (dockSettings)
            dock.add(this._slider(dockSettings, 'dash-max-icon-size', 'Dock 图标大小', '像素；调大后 Dock 整体变高', 16, 64, 4));

        // 面板液态玻璃（参数与气泡、Dock 独立）
        const panelGlass = new Adw.PreferencesGroup({
            title: '面板液态玻璃',
            description: '让 GNOME 顶栏背景也使用液态玻璃；参数与气泡、Dock 完全独立。',
        });
        page.add(panelGlass);

        panelGlass.add(this._switch(settings, 'panel-glass', '启用面板玻璃',
            '顶栏变为液态玻璃，窗口内容会透过顶栏显示'));
        const panelSliders = [
            this._slider(settings, 'panel-glass-tint', '染色浓度', '百分比，0 = 最透明', 0, 40, 1),
            this._slider(settings, 'panel-glass-radius', '圆角', '占面板高度的百分比，0 = 直角', 0, 50, 5),
            this._slider(settings, 'panel-glass-edge', '边缘折射', '折射带厚度，像素', 2, 30, 1),
            this._slider(settings, 'panel-glass-blur', '模糊强度', '背景模糊半径，0 = 不模糊', 0, 20, 1),
        ];
        for (const row of panelSliders)
            panelGlass.add(row);
        const syncPanelSensitive = () => {
            const on = settings.get_boolean('panel-glass');
            for (const row of panelSliders)
                row.sensitive = on;
        };
        settings.connect('changed::panel-glass', syncPanelSensitive);
        syncPanelSensitive();

        // 窗口液态玻璃（应用窗口背景；由 Blur my Shell 的应用窗口模糊实现）
        const windowGlass = new Adw.PreferencesGroup({
            title: '窗口液态玻璃',
            description: '让应用窗口背景也变成半透明液态玻璃；参数独立于面板与 Dock。',
        });
        page.add(windowGlass);

        windowGlass.add(this._switch(settings, 'window-glass', '启用窗口玻璃',
            '所有应用窗口变为半透明液态玻璃（含聚焦窗口）'));
        windowGlass.add(this._switch(settings, 'window-glass-liquid', '液态折射',
            '开启使用折射+噪点管线；关闭则用普通磨砂模糊'));
        const windowSliders = [
            this._slider(settings, 'window-glass-opacity', '不透明度', '百分比；越低窗口越透明', 40, 100, 1),
            this._slider(settings, 'window-glass-radius', '窗口圆角', '像素', 0, 30, 1),
        ];
        for (const row of windowSliders)
            windowGlass.add(row);
        const syncWindowSensitive = () => {
            const on = settings.get_boolean('window-glass');
            for (const row of windowSliders)
                row.sensitive = on;
        };
        settings.connect('changed::window-glass', syncWindowSensitive);
        syncWindowSensitive();

        // 顶部气泡（只影响屏幕顶部那一排）
        const bubble = new Adw.PreferencesGroup({
            title: '顶部气泡',
            description: '只影响屏幕顶部的状态气泡；Dock 的外观在上方「Dock」分组里调。',
        });
        page.add(bubble);

        bubble.add(this._slider(settings, 'bubble-scale', '气泡大小', '百分比，100 = 原始大小', 70, 200, 5));
        bubble.add(this._slider(settings, 'group-spacing', '气泡间距', '像素', 0, 30, 1));
        bubble.add(this._slider(settings, 'top-offset', '顶部距离', '像素', 0, 80, 1));
        bubble.add(this._switch(settings, 'hide-panel-clock', '隐藏顶栏时钟', '顶栏展开时隐藏系统时钟，避免和气泡重复'));

        const resetButton = new Gtk.Button({label: '恢复默认外观', valign: Gtk.Align.CENTER});
        resetButton.connect('clicked', () => {
            for (const key of ['bubble-scale', 'corner-radius', 'group-spacing',
                'glass-tint', 'dock-glass', 'dock-padding', 'dock-spacing', 'dock-bottom-margin', 'dock-width',
                'panel-glass', 'panel-glass-tint', 'panel-glass-radius',
                'panel-glass-edge', 'panel-glass-blur',
                'window-glass', 'window-glass-opacity',
                'window-glass-radius', 'window-glass-liquid',
                'blur', 'top-offset', 'hide-panel-clock'])
                settings.reset(key);
        });
        const resetRow = new Adw.ActionRow({title: '恢复默认'});
        resetRow.add_suffix(resetButton);
        dock.add(resetRow);

        // 显示内容
        const content = new Adw.PreferencesGroup({title: '显示内容'});
        page.add(content);

        content.add(this._switch(settings, 'show-clock', '显示时间', null));
        content.add(this._switch(settings, 'show-cpu', 'CPU', null));
        content.add(this._switch(settings, 'show-mem', '内存', null));
        content.add(this._switch(settings, 'show-temp', '温度', null));
        content.add(this._switch(settings, 'show-net', '网速', null));
        content.add(this._slider(settings, 'stats-interval', '刷新间隔', '秒', 1, 10));

        // 兼容
        const compat = new Adw.PreferencesGroup({title: '兼容'});
        page.add(compat);

        compat.add(this._switch(settings, 'hide-vitals-panel', '隐藏 Vitals 面板项',
            '气泡已显示性能数据时，可隐藏顶栏的 Vitals 数字'));
    }

    _switch(settings, key, title, subtitle) {
        const row = subtitle
            ? new Adw.SwitchRow({title, subtitle})
            : new Adw.SwitchRow({title});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _slider(settings, key, title, subtitle, lower, upper, step = 1) {
        const params = {title};
        if (subtitle)
            params.subtitle = subtitle;

        const row = new Adw.ActionRow(params);

        const valueLabel = new Gtk.Label({
            xalign: 1,
            width_chars: 3,
            valign: Gtk.Align.CENTER,
        });
        valueLabel.add_css_class('dim-label');
        valueLabel.add_css_class('numeric');

        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: step,
                page_increment: step * 2,
            }),
            draw_value: false,
            digits: 0,
            width_request: 170,
            valign: Gtk.Align.CENTER,
        });

        const showValue = value => valueLabel.set_text(`${Math.round(value)}`);

        const value = settings.get_int(key);
        scale.set_value(value);
        showValue(value);

        let syncing = false;

        scale.connect('value-changed', () => {
            if (syncing)
                return;
            const v = Math.round(scale.get_value());
            showValue(v);
            if (v !== settings.get_int(key))
                settings.set_int(key, v);
        });

        settings.connect(`changed::${key}`, () => {
            const v = settings.get_int(key);
            showValue(v);
            if (Math.round(scale.get_value()) !== v) {
                syncing = true;
                scale.set_value(v);
                syncing = false;
            }
        });

        row.add_suffix(scale);
        row.add_suffix(valueLabel);
        return row;
    }
}