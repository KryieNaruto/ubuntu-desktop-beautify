import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const STAT_KEYS = ['cpu', 'mem', 'temp', 'net'];

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes)
            return null;
        return new TextDecoder().decode(bytes);
    } catch (e) {
        return null;
    }
}

function formatRate(bytesPerSecond) {
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0)
        return '0';

    const units = ['', 'K', 'M', 'G'];
    let value = bytesPerSecond;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }

    let text;
    if (value >= 100) {
        text = String(Math.round(value));
    } else {
        text = value.toFixed(1);
        if (text.endsWith('.0'))
            text = text.slice(0, -2);
    }

    return `${text}${units[unit]}`;
}

class StatsReader {
    constructor() {
        this._prevCpu = this._readCpu();
        this._prevNet = this._readNet();
        this._tempPaths = this._findTempSensors();
    }

    _readCpu() {
        const text = readText('/proc/stat');
        if (!text)
            return null;

        const line = text.split('\n', 1)[0];
        if (!line || !line.startsWith('cpu'))
            return null;

        const parts = line.trim().split(/\s+/).slice(1, 9).map(Number);
        if (parts.length < 8 || parts.some(n => !Number.isFinite(n)))
            return null;

        const idle = parts[3] + parts[4];
        const total = parts.reduce((sum, n) => sum + n, 0);
        if (total <= 0)
            return null;

        return {idle, total};
    }

    _readMemPercent() {
        const text = readText('/proc/meminfo');
        if (!text)
            return null;

        let total = 0;
        let available = 0;
        for (const line of text.split('\n')) {
            const match = /^(\w+):\s+(\d+)/.exec(line);
            if (!match)
                continue;
            if (match[1] === 'MemTotal')
                total = Number(match[2]);
            else if (match[1] === 'MemAvailable')
                available = Number(match[2]);
        }

        if (!total || !available)
            return null;

        const percent = Math.round(100 * (total - available) / total);
        return Math.max(0, Math.min(100, percent));
    }

    _findTempSensors() {
        const paths = [];
        try {
            const hwmonDir = Gio.File.new_for_path('/sys/class/hwmon');
            const hwmons = hwmonDir.enumerate_children(
                'standard::name', Gio.FileQueryInfoFlags.NONE, null);
            try {
                let info;
                while ((info = hwmons.next_file(null)) !== null) {
                    const hwmonPath = `/sys/class/hwmon/${info.get_name()}`;
                    try {
                        const dir = Gio.File.new_for_path(hwmonPath);
                        const files = dir.enumerate_children(
                            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
                        try {
                            let fileInfo;
                            while ((fileInfo = files.next_file(null)) !== null) {
                                const name = fileInfo.get_name();
                                if (/^temp\d+_input$/.test(name))
                                    paths.push(`${hwmonPath}/${name}`);
                            }
                        } finally {
                            files.close(null);
                        }
                    } catch (e) {
                        // 某个 hwmon 目录不可读时忽略
                    }
                }
            } finally {
                hwmons.close(null);
            }
        } catch (e) {
            // /sys/class/hwmon 不可用时没有温度传感器
        }
        return paths;
    }

    _readTemp() {
        if (!this._tempPaths || this._tempPaths.length === 0)
            return null;

        let max = 0;
        for (const path of this._tempPaths) {
            const text = readText(path);
            if (!text)
                continue;
            const value = Number(text.trim());
            if (!Number.isFinite(value))
                continue;
            if (value < 1000 || value > 120000)
                continue;
            if (value > max)
                max = value;
        }

        if (max <= 0)
            return null;
        return Math.round(max / 1000);
    }

    _readNet() {
        const text = readText('/proc/net/dev');
        if (!text)
            return null;

        const lines = text.split('\n');
        let rx = 0;
        let tx = 0;
        for (let i = 2; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line)
                continue;

            const colon = line.indexOf(':');
            if (colon < 0)
                continue;

            const iface = line.slice(0, colon).trim();
            if (!iface || iface === 'lo')
                continue;

            const fields = line.slice(colon + 1).trim().split(/\s+/);
            const rxBytes = Number(fields[0]);
            const txBytes = Number(fields[8]);
            if (Number.isFinite(rxBytes))
                rx += rxBytes;
            if (Number.isFinite(txBytes))
                tx += txBytes;
        }

        return {rx, tx, t: GLib.get_monotonic_time()};
    }

    sample() {
        const result = {cpu: null, mem: null, temp: null, net: null};

        const cpu = this._readCpu();
        if (cpu && this._prevCpu) {
            const dTotal = cpu.total - this._prevCpu.total;
            const dIdle = cpu.idle - this._prevCpu.idle;
            if (dTotal > 0) {
                const usage = 100 * (1 - dIdle / dTotal);
                result.cpu = `${Math.round(Math.max(0, Math.min(100, usage)))}%`;
            }
        }
        if (cpu)
            this._prevCpu = cpu;

        const mem = this._readMemPercent();
        if (mem !== null)
            result.mem = `${mem}%`;

        const temp = this._readTemp();
        if (temp !== null)
            result.temp = `${temp}°`;

        const net = this._readNet();
        if (net && this._prevNet) {
            const dt = (net.t - this._prevNet.t) / 1000000;
            if (dt > 0) {
                const down = Math.max(0, (net.rx - this._prevNet.rx) / dt);
                const up = Math.max(0, (net.tx - this._prevNet.tx) / dt);
                result.net = `↓${formatRate(down)} ↑${formatRate(up)}`;
            }
        }
        if (net)
            this._prevNet = net;

        return result;
    }
}

const StatusPill = GObject.registerClass(
class StatusPill extends St.Button {
    _init(settings) {
        super._init({
            style_class: 'sb-pill',
            reactive: true,
            can_focus: true,
            track_hover: true,
        });

        this._settings = settings;

        this._wrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
        });
        this.set_child(this._wrapper);

        this._shadow = new St.Widget({style_class: 'sb-shadow'});
        this._sbGlassBg = new St.Widget({style_class: 'sb-blur'});
        this._sbTint = new St.Widget({style_class: 'sb-tint'});
        this._content = new St.BoxLayout({
            style_class: 'sb-content',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._wrapper.add_child(this._shadow);
        this._wrapper.add_child(this._sbGlassBg);
        this._wrapper.add_child(this._sbTint);
        this._wrapper.add_child(this._content);

        this._wrapper.x_align = Clutter.ActorAlign.FILL;
        this._wrapper.y_align = Clutter.ActorAlign.FILL;
        this._wrapper.x_expand = true;
        this._wrapper.y_expand = true;

        for (const layer of [this._shadow, this._sbGlassBg, this._sbTint, this._content]) {
            layer.x_align = Clutter.ActorAlign.FILL;
            layer.y_align = Clutter.ActorAlign.FILL;
            layer.x_expand = true;
            layer.y_expand = true;
        }

        for (const layer of [this._shadow, this._sbGlassBg, this._sbTint]) {
            layer.add_constraint(new Clutter.BindConstraint({
                source: this._wrapper,
                coordinate: Clutter.BindCoordinate.SIZE,
            }));
        }

        this._clock = new St.Label({
            style_class: 'sb-clock',
            text: '--:--',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._content.add_child(this._clock);

        this._statsBox = new St.BoxLayout({
            style_class: 'sb-stats',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._content.add_child(this._statsBox);
        this._rows = new Map();
        this._rowIds = '';

        this.connect('notify::hover', () => {
            if (this.hover)
                this._sbTint.add_style_class_name('sb-tint-hover');
            else
                this._sbTint.remove_style_class_name('sb-tint-hover');
        });
    }

    applyMetrics(metrics) {
        this._metrics = metrics;
        const radiusStyle = `border-radius: ${metrics.radius}px;`;
        this.set_style(`height: ${metrics.height}px; ${radiusStyle}`);
        for (const layer of [this._shadow, this._sbGlassBg, this._sbTint])
            layer.set_style(radiusStyle);
        this._content.set_style(`padding: 0 ${metrics.pillPadX}px; spacing: ${metrics.pillGap}px;`);
        this._clock.set_style(`font-size: ${metrics.clockFont}px;`);
        this._statsBox.set_style(`spacing: ${metrics.statsGap}px;`);
        for (const row of this._rows.values())
            this._applyRowMetrics(row, metrics);
    }

    _applyRowMetrics(row, metrics) {
        row.row.set_style(`spacing: ${metrics.statGap}px;`);
        row.icon.icon_size = metrics.statIcon;
        row.value.set_style(`font-size: ${metrics.valueFont}px;`);
    }

    setClock(text) {
        if (this._clock.text !== text)
            this._clock.text = text;
    }

    syncStats(entries) {
        const ids = entries.map(e => e.id).join('|');
        if (ids !== this._rowIds) {
            this._rowIds = ids;
            this._statsBox.destroy_all_children();
            this._rows.clear();

            for (const entry of entries) {
                const row = new St.BoxLayout({
                    style_class: 'sb-stat',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                const icon = new St.Icon({
                    icon_size: this._metrics?.statIcon ?? 16,
                    style_class: 'sb-stat-icon',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                if (entry.gicon)
                    icon.gicon = entry.gicon;
                else
                    icon.icon_name = entry.iconName || 'dialog-information-symbolic';

                const value = new St.Label({
                    style_class: 'sb-v',
                    text: entry.text ?? '--',
                    y_align: Clutter.ActorAlign.CENTER,
                });

                row.add_child(icon);
                row.add_child(value);
                this._statsBox.add_child(row);
                this._rows.set(entry.id, {row, icon, value});
                if (this._metrics)
                    this._applyRowMetrics({row, icon, value}, this._metrics);
            }
            return;
        }

        for (const entry of entries) {
            const row = this._rows.get(entry.id);
            if (!row)
                continue;
            const text = entry.text ?? '--';
            if (row.value.text !== text)
                row.value.text = text;
            if (entry.gicon)
                row.icon.gicon = entry.gicon;
        }
    }
});

const AppBubble = GObject.registerClass(
class AppBubble extends St.Button {
    _init(source) {
        super._init({
            style_class: 'sb-app',
            reactive: true,
            can_focus: true,
            track_hover: true,
        });

        this._source = source;

        this._wrapper = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
        });
        this.set_child(this._wrapper);

        this._shadow = new St.Widget({style_class: 'sb-shadow'});
        this._sbGlassBg = new St.Widget({style_class: 'sb-blur'});
        this._sbTint = new St.Widget({style_class: 'sb-tint'});
        this._content = new St.BoxLayout({
            style_class: 'sb-app-content',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._wrapper.add_child(this._shadow);
        this._wrapper.add_child(this._sbGlassBg);
        this._wrapper.add_child(this._sbTint);
        this._wrapper.add_child(this._content);

        this._wrapper.x_align = Clutter.ActorAlign.FILL;
        this._wrapper.y_align = Clutter.ActorAlign.FILL;
        this._wrapper.x_expand = true;
        this._wrapper.y_expand = true;

        for (const layer of [this._shadow, this._sbGlassBg, this._sbTint, this._content]) {
            layer.x_align = Clutter.ActorAlign.FILL;
            layer.y_align = Clutter.ActorAlign.FILL;
            layer.x_expand = true;
            layer.y_expand = true;
        }

        for (const layer of [this._shadow, this._sbGlassBg, this._sbTint]) {
            layer.add_constraint(new Clutter.BindConstraint({
                source: this._wrapper,
                coordinate: Clutter.BindCoordinate.SIZE,
            }));
        }

        this._icon = new St.Icon({
            icon_size: 18,
            style_class: 'sb-app-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (source.icon)
            this._icon.gicon = source.icon;
        else
            this._icon.icon_name = source.iconName || 'dialog-information-symbolic';
        this._content.add_child(this._icon);

        this._badge = new St.Label({
            style_class: 'sb-badge',
            text: '0',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._content.add_child(this._badge);

        this.accessible_name = source.title || '';
        this.updateCount();

        this.connect('notify::hover', () => {
            if (this.hover)
                this._sbTint.add_style_class_name('sb-tint-hover');
            else
                this._sbTint.remove_style_class_name('sb-tint-hover');
        });
    }

    applyMetrics(metrics) {
        this._metrics = metrics;
        const radiusStyle = `border-radius: ${metrics.radius}px;`;
        this.set_style(`height: ${metrics.height}px; ${radiusStyle}`);
        for (const layer of [this._shadow, this._sbGlassBg, this._sbTint])
            layer.set_style(radiusStyle);
        this._content.set_style(`padding: 0 ${metrics.appPadX}px; spacing: ${metrics.appGap}px;`);
        this._icon.icon_size = metrics.appIcon;
        this._badge.set_style(
            `border-radius: ${metrics.badgeRadius}px; ` +
            `font-size: ${metrics.badgeFont}px; ` +
            `padding: ${metrics.badgePadY}px ${metrics.badgePadX}px;`);
    }

    getSource() {
        return this._source;
    }

    updateCount() {
        const count = this._source?.count ?? 0;
        if (count <= 0) {
            this._badge.hide();
            return;
        }
        this._badge.text = count > 99 ? '99+' : String(count);
        this._badge.show();
    }
});

export default class StatusBubblesExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._stats = new StatsReader();
        this._bubbles = new Map();
        this._indicatorBubbles = new Map();
        this._dockGlass = new Map();
        this._dockGlassQueued = false;
        this._panelGlass = null;
        this._bmsPanelSettings = null;
        this._bmsPanelBlurSaved = null;
        this._bmsWindowSettings = null;
        this._bmsWindowSaved = null;
        this._windowGlassSig = '';
        this._getAppIndicatorIcons = null;
        this._iconTheme = new St.IconTheme();
        this._indicatorSignals = new Map();
        this._indicatorBlink = new Map();
        this._sourceSignals = new Map();
        this._removing = new Set();
        this._signals = [];
        this._clockTimerId = 0;
        this._statsTimerId = 0;
        this._idleId = 0;
        this._startupOverviewId = 0;
        this._overviewGuardId = 0;
        this._startupGuardUntil = 0;
        this._dbgTimerId = 0;
        this._glassTimerId = 0;
        this._glassPaintId = 0;
        this._glassStagePainted = false;
        this._glassSelfPaints = 0;
        this._glassTrailing = false;
        this._trayVisibleId = 0;
        this._RefractionEffect = null;
        this._CornerEffect = null;
        this._DynamicPipeline = null;
        this._bmsActive = Main.extensionManager?.lookup('blur-my-shell@aunetx')?.state === ExtensionState.ACTIVE;
        this._bmsDashBlurSaved = null;
        this._bmsDashSettings = null;
        this._visible = null;
        this._panelOnScreen = null;

        this._box = new St.BoxLayout({
            style_class: 'sb-group',
            reactive: false,
        });
        Main.layoutManager.uiGroup.add_child(this._box);

        const tray = Main.messageTray;
        if (tray && tray.get_parent() === Main.layoutManager.uiGroup)
            Main.layoutManager.uiGroup.set_child_below_sibling(this._box, tray);

        this._pill = new StatusPill(this._settings);
        this._box.add_child(this._pill);
        this._pill.connect('clicked', () => this._openPanel());
        this._openPrefsFromActor(this._pill);

        this._bars = [{
            monitor: Main.layoutManager.primaryMonitor,
            box: this._box,
            pill: this._pill,
            primary: true,
        }];

        this._connectSignals();
        this._syncMonitorBars();
        this._applySettings();
        this._syncSources();
        this._loadGlassEffects();
        this._glassPaintId = global.stage.connect(
            'before-paint', () => this._onStageBeforePaint());
        this._startTimers();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
            this._applyDockGlass();
            return GLib.SOURCE_REMOVE;
        });
        this._updateClock();
        this._updateStats();

        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            this._panelOnScreen = this._panelIsOnScreen();
            this._updatePosition();
            if (Main.messageTray?.visible)
                this._updateBannerOffset();
            this._updateVisibility();
            return GLib.SOURCE_REMOVE;
        });

        this._dbgTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            const pb = Main.layoutManager.panelBox;
            console.log(`[ubuntu-desktop-beautify] dbg panel=${!!pb} visible=${pb?.visible} y=${pb?.y} ty=${pb?.translation_y} h=${pb?.height} op=${pb?.opacity} overview=${Main.overview?.visible} locked=${Main.sessionMode?.isLocked} boxVisible=${this._box?.visible} boxOp=${this._box?.opacity} pos=${this._box?.x},${this._box?.y} size=${this._box?.width}x${this._box?.height} parent=${this._box?.get_parent()?.name}`);
            const p = this._pill;
            console.log(`[ubuntu-desktop-beautify] layers pill=${p?.width}x${p?.height} wrapper=${p?._wrapper?.width}x${p?._wrapper?.height} shadow=${p?._shadow?.width}x${p?._shadow?.height} bg=${p?._sbGlassBg?.width}x${p?._sbGlassBg?.height} tint=${p?._sbTint?.width}x${p?._sbTint?.height} tintVis=${p?._sbTint?.visible} tintOp=${p?._sbTint?.opacity} effects=${p?._sbEffects?.length ?? 0}`);
            return GLib.SOURCE_REMOVE;
        });

        this._startupOverviewId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
            this._startupOverviewId = 0;
            if (Main.overview?.visible)
                Main.overview.hide();
            return GLib.SOURCE_REMOVE;
        });

        this._startupGuardUntil = GLib.get_monotonic_time() + 5 * 1000000;
        this._overviewGuardId = Main.overview.connect('showing', () => {
            if (GLib.get_monotonic_time() < this._startupGuardUntil)
                Main.overview.hide();
        });

        if (Main.overview?.visible)
            Main.overview.hide();
    }

    disable() {
        this._stopTimers();
        if (this._idleId) {
            try {
                GLib.source_remove(this._idleId);
            } catch (e) {
                // 已经触发过
            }
            this._idleId = 0;
        }

        if (this._startupOverviewId) {
            try {
                GLib.source_remove(this._startupOverviewId);
            } catch (e) {
                // 已触发
            }
            this._startupOverviewId = 0;
        }

        if (this._overviewGuardId) {
            try {
                Main.overview.disconnect(this._overviewGuardId);
            } catch (e) {
                // 已断开
            }
            this._overviewGuardId = 0;
        }

        if (this._glassPaintId) {
            try {
                global.stage.disconnect(this._glassPaintId);
            } catch (e) {
                // 已断开
            }
            this._glassPaintId = 0;
        }

        if (this._dbgTimerId) {
            try {
                GLib.source_remove(this._dbgTimerId);
            } catch (e) {
                // 已经触发过
            }
            this._dbgTimerId = 0;
        }

        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch (e) {
                // 对象已销毁
            }
        }
        this._signals = [];

        if (this._sourceSignals) {
            for (const [source, id] of this._sourceSignals) {
                try {
                    source.disconnect(id);
                } catch (e) {
                    // source 已被移除
                }
            }
            this._sourceSignals.clear();
        }

        if (this._bubbles) {
            for (const bubble of this._bubbles.values()) {
                try {
                    bubble.destroy();
                } catch (e) {
                    // 已销毁
                }
            }
            this._bubbles.clear();
        }

        if (this._indicatorBubbles) {
            for (const bubble of this._indicatorBubbles.values()) {
                try {
                    bubble.destroy();
                } catch (e) {
                    // 已销毁
                }
            }
            this._indicatorBubbles.clear();
        }
        this._removing?.clear();

        if (this._indicatorSignals) {
            for (const [proxy, id] of this._indicatorSignals.values()) {
                try {
                    proxy.disconnect(id);
                } catch (e) {
                    // proxy 已销毁
                }
            }
            this._indicatorSignals.clear();
        }
        this._indicatorBlink?.clear();

        Main.panel.statusArea.dateMenu?._clockDisplay?.show();
        Main.panel.statusArea.vitalsMenu?.show();

        if (Main.messageTray?._bannerBin)
            Main.messageTray._bannerBin.translation_y = 0;

        for (const bar of this._bars ?? []) {
            if (bar.primary)
                continue;
            try {
                this._removeGlassEffects(bar.pill);
            } catch (e) {
                // 已销毁
            }
            try {
                bar.pill?.destroy();
            } catch (e) {
                // 已销毁
            }
            try {
                bar.box?.destroy();
            } catch (e) {
                // 已销毁
            }
        }
        this._bars = null;

        this._removeGlassEffects(this._pill);
        try {
            this._pill?.destroy();
        } catch (e) {
            // 已销毁
        }
        try {
            this._box?.destroy();
        } catch (e) {
            // 已销毁
        }

        this._pill = null;
        this._clearDockGlass();
        this._clearPanelGlass();
        this._setBmsWindowGlass(false);
        this._box = null;
        this._stats = null;
        this._settings = null;
        this._bubbles = null;
        this._indicatorBubbles = null;
        this._indicatorSignals = null;
        this._indicatorBlink = null;
        this._sourceSignals = null;
        this._removing = null;
        this._panelOnScreen = null;
    }

    _connectSignals() {
        const add = (obj, id) => {
            if (obj && id)
                this._signals.push([obj, id]);
        };

        if (Main.messageTray) {
            add(Main.messageTray,
                Main.messageTray.connect('source-added', () => this._syncSources()));
            add(Main.messageTray,
                Main.messageTray.connect('source-removed', () => this._syncSources()));
        }

        const panelBox = Main.layoutManager.panelBox;
        if (panelBox) {
            add(panelBox,
                panelBox.connect('notify::visible', () => this._onPanelStateChanged()));
            add(panelBox, panelBox.connect('notify::y', () => this._onPanelStateChanged()));
            add(panelBox, panelBox.connect('notify::translation-y', () => this._onPanelStateChanged()));
        }

        if (Main.overview) {
            add(Main.overview,
                Main.overview.connect('showing', () => this._updateVisibility()));
            add(Main.overview,
                Main.overview.connect('hidden', () => this._updateVisibility()));
        }

        if (Main.sessionMode) {
            add(Main.sessionMode,
                Main.sessionMode.connect('updated', () => this._updateVisibility()));
        }

        add(Main.layoutManager,
            Main.layoutManager.connect('monitors-changed', () => {
                this._panelOnScreen = this._panelIsOnScreen();
                this._syncMonitorBars();
                this._updatePosition();
                this._applyDockGlass();
                this._applyPanelGlass();
            }));

        add(this._box,
            this._box.connect('notify::width', () => this._updatePosition()));

        add(this._settings,
            this._settings.connect('changed', () => this._applySettings()));

        const uiRoot = Main.layoutManager.uiGroup ?? Main.uiGroup;
        if (uiRoot)
            add(uiRoot, uiRoot.connect('child-added', () => this._queueDockGlass()));
        add(Main.extensionManager,
            Main.extensionManager.connect('extension-state-changed', () => this._queueDockGlass()));

        if (Main.messageTray) {
            add(Main.messageTray,
                Main.messageTray.connect('notify::visible', () => this._onTrayVisibilityChanged()));
        }
    }

    // 副屏也放一条同样的时间/性能胶囊。主屏那条保持原样承载通知与托盘气泡，
    // 副屏只镜像胶囊本体（点击同样打开通知面板）。
    _syncMonitorBars() {
        if (!this._box || !this._pill || !this._bars)
            return;

        const monitors = Main.layoutManager.monitors ?? [];
        const primary = Main.layoutManager.primaryMonitor;
        if (!monitors.length || !primary)
            return;

        const sameMonitor = (a, b) => !!a && !!b &&
            a.x === b.x && a.y === b.y &&
            a.width === b.width && a.height === b.height;

        const primaryBar = this._bars.find(bar => bar.primary);
        if (primaryBar && !sameMonitor(primaryBar.monitor, primary))
            primaryBar.monitor = primary;

        const wanted = monitors.filter(monitor => !sameMonitor(monitor, primary));

        for (const bar of [...this._bars]) {
            if (bar.primary)
                continue;
            if (!wanted.some(monitor => sameMonitor(monitor, bar.monitor)))
                this._destroyBar(bar);
        }

        for (const monitor of wanted) {
            if (this._bars.some(bar => !bar.primary && sameMonitor(bar.monitor, monitor)))
                continue;
            this._bars.push(this._createBar(monitor));
        }

        this._applyAppearance();
        this._updatePosition();
    }

    _createBar(monitor) {
        const box = new St.BoxLayout({
            style_class: 'sb-group',
            reactive: false,
        });
        Main.layoutManager.uiGroup.add_child(box);

        const tray = Main.messageTray;
        if (tray && tray.get_parent() === Main.layoutManager.uiGroup)
            Main.layoutManager.uiGroup.set_child_below_sibling(box, tray);

        const pill = new StatusPill(this._settings);
        box.add_child(pill);
        pill.connect('clicked', () => this._openPanel());
        this._openPrefsFromActor(pill);
        box.connect('notify::width', () => this._updatePosition());
        this._applyGlassTo(pill);

        // 副屏只做镜像，不承载通知气泡；可见性跟随主屏当前状态
        box.opacity = this._visible === false ? 0 : 255;
        if (this._visible === false)
            box.hide();

        return {monitor, box, pill, primary: false};
    }

    _destroyBar(bar) {
        const index = this._bars?.indexOf(bar) ?? -1;
        if (index >= 0)
            this._bars.splice(index, 1);

        try {
            this._removeGlassEffects(bar.pill);
        } catch (e) {
            // 已销毁
        }
        try {
            bar.pill?.destroy();
        } catch (e) {
            // 已销毁
        }
        try {
            bar.box?.destroy();
        } catch (e) {
            // 已销毁
        }
    }

    _allBoxes() {
        const boxes = this._box ? [this._box] : [];
        for (const bar of this._bars ?? []) {
            if (!bar.primary && bar.box)
                boxes.push(bar.box);
        }
        return boxes;
    }

    _syncSources() {
        if (!this._box || !this._bubbles)
            return;

        const tray = Main.messageTray;
        if (!tray)
            return;

        const sources = tray.getSources();
        const active = new Set(sources);

        for (const source of sources) {
            if ((source.count ?? 0) > 0 &&
                !this._bubbles.has(source) &&
                !this._removing.has(source))
                this._addBubble(source);
        }

        for (const source of [...this._bubbles.keys()]) {
            if ((!active.has(source) || (source.count ?? 0) === 0) &&
                !this._removing.has(source))
                this._removeBubble(source);
        }

        for (const source of this._bubbles.keys()) {
            if (!this._removing.has(source))
                this._bubbles.get(source)?.updateCount();
        }
    }

    _addBubble(source) {
        const bubble = new AppBubble(source);
        bubble.applyMetrics(this._metrics ?? this._computeMetrics());
        this._openPrefsFromActor(bubble);
        bubble.connect('clicked', () => this._openPanel());
        bubble.set_pivot_point(0.5, 0.5);
        bubble.opacity = 0;
        bubble.set_scale(0.7, 0.7);

        this._box.add_child(bubble);
        this._bubbles.set(source, bubble);

        bubble.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        const signalId = source.connect('notify::count', () => {
            this._bubbles.get(source)?.updateCount();
            this._syncSources();
        });
        this._sourceSignals.set(source, signalId);

        this._applyGlassTo(bubble);
        console.log(`[ubuntu-desktop-beautify] + ${source.title} ×${source.count}`);
    }

    _removeBubble(source) {
        if (this._removing.has(source))
            return;

        const bubble = this._bubbles.get(source);
        if (!bubble)
            return;

        const signalId = this._sourceSignals.get(source);
        if (signalId !== undefined) {
            try {
                source.disconnect(signalId);
            } catch (e) {
                // source 已被移除
            }
            this._sourceSignals.delete(source);
        }

        this._removing.add(source);
        bubble.ease({
            opacity: 0,
            scale_x: 0.7,
            scale_y: 0.7,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                this._bubbles?.delete(source);
                this._removing?.delete(source);
                this._removeGlassEffects(bubble);
                try {
                    bubble.destroy();
                } catch (e) {
                    // 已销毁
                }
                this._syncSources();
            },
        });

        console.log(`[ubuntu-desktop-beautify] - ${source.title} ×${source.count}`);
    }

    _openPanel() {
        try {
            Main.panel.toggleCalendar();
        } catch (e) {
            Main.panel.statusArea.dateMenu?.menu?.toggle();
        }
    }

    _onStageBeforePaint() {
        // 同一帧会为每个 stage view 各发一次；刷新自己引起的那些整批吞掉
        if (this._glassSelfPaints > 0) {
            this._glassSelfPaints--;
            return;
        }
        this._glassStagePainted = true;
    }

    _glassTick() {
        if (!this._box?.visible) {
            this._glassStagePainted = false;
            this._glassTrailing = false;
            this._glassSelfPaints = 0;
            return;
        }

        const dirty = this._glassStagePainted;
        this._glassStagePainted = false;
        if (!dirty && !this._glassTrailing) {
            this._glassSelfPaints = 0;
            return;
        }

        // 被外部变化触发的刷新之后，下一 tick 再补一帧，接住动画最后一帧
        this._glassTrailing = dirty;
        this._glassSelfPaints = Math.max(1, Main.layoutManager.monitors.length);
        this._refreshGlassCapture();
    }

    _refreshGlassCapture() {
        if (!this._DynamicPipeline || !this._box?.visible)
            return;

        const captures = [];
        const collect = widget => {
            const capture = widget?._sbCapture;
            if (capture?.actor?.mapped)
                captures.push(capture);
        };

        collect(this._pill);
        for (const bar of this._bars ?? []) {
            if (!bar.primary)
                collect(bar.pill);
        }
        for (const bubble of this._bubbles?.values() ?? [])
            collect(bubble);
        for (const state of this._dockGlass?.values() ?? [])
            collect(state.holder);

        for (const capture of captures) {
            try {
                capture.content?.queue_redraw();
                for (const effect of capture.effects ?? []) {
                    if (typeof effect.queue_repaint === 'function')
                        effect.queue_repaint();
                }
                capture.dp.repaint_effect();
            } catch (e) {
                // pipeline 已销毁
            }
        }
    }

    _startTimers() {
        this._stopTimers();

        this._clockTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, 1, () => {
                this._updateClock();
                return GLib.SOURCE_CONTINUE;
            });

        this._startStatsTimer();

        this._glassTimerId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, 100, () => {
                this._glassTick();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _startStatsTimer() {
        if (this._statsTimerId) {
            try {
                GLib.source_remove(this._statsTimerId);
            } catch (e) {
                // 已经移除
            }
            this._statsTimerId = 0;
        }

        if (!this._settings)
            return;

        let interval = this._settings.get_int('stats-interval');
        if (!Number.isFinite(interval))
            interval = 2;
        interval = Math.max(1, Math.min(10, interval));

        this._statsTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, interval, () => {
                this._updateStats();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _stopTimers() {
        if (this._clockTimerId) {
            try {
                GLib.source_remove(this._clockTimerId);
            } catch (e) {
                // 已经移除
            }
            this._clockTimerId = 0;
        }
        if (this._statsTimerId) {
            try {
                GLib.source_remove(this._statsTimerId);
            } catch (e) {
                // 已经移除
            }
            this._statsTimerId = 0;
        }
        if (this._glassTimerId) {
            try {
                GLib.source_remove(this._glassTimerId);
            } catch (e) {
                // 已经移除
            }
            this._glassTimerId = 0;
        }
    }

    _updateClock() {
        if (!this._pill)
            return;
        const text = GLib.DateTime.new_now_local().format('%H:%M');
        if (!text)
            return;
        for (const bar of this._bars ?? [])
            bar.pill?.setClock(text);
    }

    _updateStats() {
        if (!this._pill)
            return;

        const menu = Main.panel.statusArea.vitalsMenu;
        const labels = menu?._hotLabels;
        const entries = [];
        const filterable = new Set(['cpu', 'mem', 'temp', 'net']);

        if (labels) {
            for (const key of Object.keys(labels)) {
                const text = labels[key]?.text;
                if (!text || text === '--' || text === 'disabled' || text === '…')
                    continue;

                const kind = this._kindForKey(key);
                if (kind && filterable.has(kind) && this._settings &&
                    !this._settings.get_boolean(`show-${kind}`))
                    continue;

                const item = menu._hotItems?.[key];
                const iconActor = item?.get_first_child?.() ?? null;
                entries.push({id: key, gicon: iconActor?.gicon ?? null, text});
            }
        }

        if (entries.length === 0) {
            const values = this._stats?.sample() ?? {};
            if (!this._settings || this._settings.get_boolean('show-cpu'))
                entries.push({id: 'cpu', iconName: 'utilities-system-monitor-symbolic', text: values.cpu ?? '--'});
            if (!this._settings || this._settings.get_boolean('show-mem'))
                entries.push({id: 'mem', iconName: 'drive-harddisk-symbolic', text: values.mem ?? '--'});
            if (!this._settings || this._settings.get_boolean('show-temp'))
                entries.push({id: 'temp', iconName: 'weather-clear-symbolic', text: values.temp ?? '--'});
        }

        for (const bar of this._bars ?? [])
            bar.pill?.syncStats(entries);
        this._syncIndicatorBubbles();
    }

    _kindForKey(key) {
        if (key.includes('processor'))
            return 'cpu';
        if (key.includes('memory'))
            return 'mem';
        if (key.includes('temperature'))
            return 'temp';
        if (key.includes('gpu'))
            return 'gpu';
        if (key.includes('network'))
            return 'net';
        return null;
    }

    _computeMetrics() {
        const scale = Math.max(0.5, (this._settings?.get_int('bubble-scale') ?? 115) / 100);
        const height = Math.round(44 * scale);
        const cornerPercent = Math.max(0, Math.min(50, this._settings?.get_int('corner-radius') ?? 50));
        const radius = Math.round(height * cornerPercent / 100);
        return {
            scale,
            height,
            radius,
            groupGap: Math.round((this._settings?.get_int('group-spacing') ?? 10) * scale),
            pillPadX: Math.round(20 * scale),
            pillGap: Math.round(16 * scale),
            statsGap: Math.round(14 * scale),
            statGap: Math.round(5 * scale),
            clockFont: Math.max(8, Math.round(16 * scale)),
            valueFont: Math.max(7, Math.round(13 * scale)),
            statIcon: Math.max(8, Math.round(16 * scale)),
            appPadX: Math.round(14 * scale),
            appGap: Math.round(7 * scale),
            appIcon: Math.max(8, Math.round(18 * scale)),
            badgeFont: Math.max(8, Math.round(10 * scale)),
            badgePadX: Math.max(2, Math.round(5 * scale)),
            badgePadY: Math.max(1, Math.round(2 * scale)),
            badgeRadius: Math.max(6, Math.round(12 * scale)),
            glassEdge: Math.max(4, Math.round(height * 0.3)),
            glassRim: Math.max(1, Math.round(1.5 * scale * 100) / 100),
            glassTint: (this._settings?.get_int('glass-tint') ?? 9) / 100,
        };
    }

    _applyAppearance() {
        if (!this._box || !this._pill)
            return;
        const metrics = this._computeMetrics();
        this._metrics = metrics;
        this._box.set_style(`spacing: ${metrics.groupGap}px;`);
        this._pill.applyMetrics(metrics);
        for (const bar of this._bars ?? []) {
            if (bar.primary)
                continue;
            bar.box.set_style(`spacing: ${metrics.groupGap}px;`);
            bar.pill.applyMetrics(metrics);
        }
        for (const bubble of this._bubbles?.values() ?? [])
            bubble.applyMetrics(metrics);
        for (const bubble of this._indicatorBubbles?.values() ?? [])
            bubble.applyMetrics(metrics);
    }

    _openSettings() {
        try {
            const app = GLib.build_filenamev([
                GLib.get_home_dir(), '.local', 'bin', 'ubuntu-desktop-beautify-settings']);
            if (GLib.file_test(app, GLib.FileTest.IS_EXECUTABLE) &&
                GLib.spawn_command_line_async(app))
                return;
        } catch (e) {
            // 独立设置应用不可用，退回扩展首选项
        }
        this.openPreferences();
    }

    _openPrefsFromActor(actor) {
        actor.connect('button-press-event', (a, event) => {
            if (event.get_button() === 3) {
                this._openSettings();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _queueDockGlass() {
        if (this._dockGlassQueued || !this._settings)
            return;
        this._dockGlassQueued = true;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._dockGlassQueued = false;
            this._applyDockGlass();
            return GLib.SOURCE_REMOVE;
        });
    }

    _applyDockGlass() {
        if (!this._settings || !this._dockGlass)
            return;

        if (!this._bmsActive || !this._settings.get_boolean('dock-glass')) {
            this._clearDockGlass();
            return;
        }

        // 本扩展要接管 Dock 玻璃，先让 BMS 自带的 Dash blur 让位，避免叠加发黑
        this._setBmsDashBlur(true);

        const found = this._findDashBackgrounds();
        const seen = new Set(found);
        for (const bg of [...this._dockGlass.keys()]) {
            if (!seen.has(bg))
                this._clearDockGlassFor(bg);
        }
        for (const bg of found)
            this._setupDockGlass(bg);
    }

    _applyPanelGlass() {
        if (!this._settings)
            return;

        const panelBox = Main.layoutManager.panelBox;
        const panel = Main.panel;
        if (!panelBox || !panel)
            return;

        const want = this._settings.get_boolean('window-glass') &&
            this._bmsActive && !!this._DynamicPipeline;
        if (!want) {
            this._clearPanelGlass();
            return;
        }

        // 接管顶栏玻璃时让 BMS 自带的面板 blur 让位，避免两层捕获叠加
        this._setBmsPanelBlur(true);

        let state = this._panelGlass;
        if (!state) {
            const glassBg = new St.Widget({
                name: 'sb-panel-glass',
                reactive: false,
            });
            glassBg.add_constraint(new Clutter.BindConstraint({
                source: panelBox,
                coordinate: Clutter.BindCoordinate.SIZE,
            }));
            glassBg.set_position(0, 0);
            panelBox.add_child(glassBg);
            try {
                panelBox.set_child_below_sibling(glassBg, panel);
            } catch (e) {
                // panel 不在 panelBox 下时，至少保证玻璃在最底层
                try {
                    panelBox.set_child_at_index(glassBg, 0);
                } catch (e2) {
                    // 层级设置不可用
                }
            }

            const holder = {_sbGlassBg: glassBg};
            const ids = [
                panelBox.connect('notify::width', () => this._syncPanelGlass()),
                panelBox.connect('notify::height', () => this._syncPanelGlass()),
            ];
            state = {
                panelBox,
                panel,
                glassBg,
                holder,
                ids,
                baseStyle: panel.get_style() ?? '',
                lastSig: '',
            };
            this._panelGlass = state;

            try {
                panel.set_style('background-color: transparent;');
            } catch (e) {
                // 面板已销毁
            }
            console.log('[ubuntu-desktop-beautify] panel glass enabled');
        }

        this._syncPanelGlass();
    }

    _syncPanelGlass() {
        const state = this._panelGlass;
        if (!state || !this._settings)
            return;

        let width = 0;
        let height = 0;
        try {
            width = state.panelBox.width ?? 0;
            height = state.panelBox.height ?? 0;
        } catch (e) {
            return;
        }
        if (width <= 0 || height <= 0)
            return;

        const shortSide = Math.min(width, height);
        // 面板与应用窗口共用一组 window-glass* 参数：
        // 圆角直接取像素值（不超过面板半高），染色由不透明度反推，
        // 边缘折射与模糊强度取内部固定值，不额外暴露旋钮。
        const windowRadius = this._settings.get_int('window-glass-radius');
        const opacity = this._settings.get_int('window-glass-opacity');
        const liquid = this._settings.get_boolean('window-glass-liquid');
        const radius = Math.max(0, Math.min(windowRadius, Math.floor(shortSide / 2)));
        const glassTint = Math.round((100 - opacity) * 0.55);
        const glassEdge = 8;
        const glassBlur = 6;
        const metrics = {
            scale: height / 44,
            height,
            radius,
            glassEdge,
            glassRim: Math.max(1, Math.round(
                1.5 * Math.max(0.6, Math.min(1.5, height / 44)) * 100) / 100),
            glassTint: glassTint / 100,
            glassBlur,
            glassLiquid: liquid,
        };
        state.holder._metrics = metrics;

        try {
            state.glassBg.set_style(`border-radius: ${radius}px;`);
        } catch (e) {
            // 已销毁
        }

        this._applyGlassTo(state.holder);
        const ok = !!(state.holder._sbCapture ||
            (state.holder._sbEffects?.length > 0));
        const sig = `${width}x${height} radius=${radius} tint=${glassTint} ` +
            `liquid=${liquid} ok=${ok}`;
        if (sig !== state.lastSig) {
            state.lastSig = sig;
            console.log(`[ubuntu-desktop-beautify] panel glass ${sig}`);
        }
    }

    _clearPanelGlass() {
        this._setBmsPanelBlur(false);

        const state = this._panelGlass;
        if (!state)
            return;
        this._panelGlass = null;

        for (const id of state.ids ?? []) {
            try {
                state.panelBox.disconnect(id);
            } catch (e) {
                // 已断开
            }
        }

        this._removeGlassEffects(state.holder);

        try {
            state.panel.set_style(state.baseStyle || null);
        } catch (e) {
            // 已销毁
        }

        try {
            state.glassBg.destroy();
        } catch (e) {
            // 已销毁
        }

        console.log('[ubuntu-desktop-beautify] panel glass disabled');
    }

    _ensureBmsPanelSettings() {
        if (this._bmsPanelSettings)
            return this._bmsPanelSettings;
        try {
            const ext = Main.extensionManager.lookup('blur-my-shell@aunetx');
            const dir = ext?.path ? `${ext.path}/schemas` : null;
            if (!dir)
                return null;
            const source = Gio.SettingsSchemaSource.new_from_directory(
                dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source?.lookup(
                'org.gnome.shell.extensions.blur-my-shell.panel', true);
            if (schema)
                this._bmsPanelSettings = new Gio.Settings({settings_schema: schema});
        } catch (e) {
            this._bmsPanelSettings = null;
        }
        return this._bmsPanelSettings;
    }

    _setBmsPanelBlur(disable) {
        const settings = this._ensureBmsPanelSettings();
        if (!settings)
            return;
        try {
            if (disable) {
                if (this._bmsPanelBlurSaved === null)
                    this._bmsPanelBlurSaved = settings.get_boolean('blur');
                if (this._bmsPanelBlurSaved && settings.get_boolean('blur'))
                    settings.set_boolean('blur', false);
            } else if (this._bmsPanelBlurSaved !== null) {
                const saved = this._bmsPanelBlurSaved;
                this._bmsPanelBlurSaved = null;
                if (settings.get_boolean('blur') !== saved)
                    settings.set_boolean('blur', saved);
            }
        } catch (e) {
            // BMS 设置不可用
        }
    }

    _applyWindowGlass() {
        if (!this._settings)
            return;
        const want = this._settings.get_boolean('window-glass') && this._bmsActive;
        this._setBmsWindowGlass(want);
        if (!want)
            return;

        const pct = this._settings.get_int('window-glass-opacity');
        const radius = this._settings.get_int('window-glass-radius');
        const liquid = this._settings.get_boolean('window-glass-liquid');
        const sig = `${pct}% radius=${radius} liquid=${liquid}`;
        if (sig !== this._windowGlassSig) {
            this._windowGlassSig = sig;
            console.log(`[ubuntu-desktop-beautify] window glass ${sig}`);
        }
    }

    _ensureBmsApplicationsSettings() {
        if (this._bmsWindowSettings)
            return this._bmsWindowSettings;
        try {
            const ext = Main.extensionManager.lookup('blur-my-shell@aunetx');
            const dir = ext?.path ? `${ext.path}/schemas` : null;
            if (!dir)
                return null;
            const source = Gio.SettingsSchemaSource.new_from_directory(
                dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source?.lookup(
                'org.gnome.shell.extensions.blur-my-shell.applications', true);
            if (schema)
                this._bmsWindowSettings = new Gio.Settings({settings_schema: schema});
        } catch (e) {
            this._bmsWindowSettings = null;
        }
        return this._bmsWindowSettings;
    }

    _setBmsWindowGlass(enable) {
        const settings = this._ensureBmsApplicationsSettings();
        if (!settings)
            return;
        try {
            if (enable) {
                if (this._bmsWindowSaved === null) {
                    this._bmsWindowSaved = {
                        blur: settings.get_boolean('blur'),
                        enableAll: settings.get_boolean('enable-all'),
                        dynamicOpacity: settings.get_boolean('dynamic-opacity'),
                        opacity: settings.get_int('opacity'),
                        radius: settings.get_int('corner-radius'),
                        pipeline: settings.get_string('pipeline'),
                        autoPipeline: settings.get_boolean('pipeline-auto-mode'),
                    };
                }
                const pct = this._settings.get_int('window-glass-opacity');
                const radius = this._settings.get_int('window-glass-radius');
                const liquid = this._settings.get_boolean('window-glass-liquid');
                settings.set_boolean('pipeline-auto-mode', false);
                settings.set_string('pipeline',
                    liquid ? 'pipeline_liquid_glass' : 'pipeline_default');
                settings.set_int('opacity',
                    Math.max(0, Math.min(255, Math.round(255 * pct / 100))));
                settings.set_int('corner-radius', radius);
                // BMS 默认只模糊非聚焦窗口；窗口玻璃要求聚焦窗口也保持质感
                settings.set_boolean('dynamic-opacity', false);
                settings.set_boolean('enable-all', true);
                settings.set_boolean('blur', true);
                return;
            }

            const saved = this._bmsWindowSaved;
            if (!saved)
                return;
            this._bmsWindowSaved = null;
            // 先关模糊，再逐项恢复，避免中间态以错误参数落盘
            settings.set_boolean('blur', false);
            settings.set_boolean('enable-all', saved.enableAll);
            settings.set_boolean('dynamic-opacity', saved.dynamicOpacity);
            settings.set_int('opacity', saved.opacity);
            settings.set_int('corner-radius', saved.radius);
            settings.set_boolean('pipeline-auto-mode', saved.autoPipeline);
            settings.set_string('pipeline', saved.pipeline);
            settings.set_boolean('blur', saved.blur);
            this._windowGlassSig = '';
            console.log('[ubuntu-desktop-beautify] window glass disabled');
        } catch (e) {
            // BMS 设置不可用
        }
    }

    _findDashBackgrounds() {
        const roots = [];
        const seenRoots = new Set();
        for (const root of [Main.layoutManager.uiGroup, Main.uiGroup]) {
            if (root && !seenRoots.has(root)) {
                seenRoots.add(root);
                roots.push(root);
            }
        }

        const results = [];
        const candidates = [];
        const seen = new Set();
        const visit = (actor, depth) => {
            if (!actor || depth > 14 || seen.has(actor))
                return;
            seen.add(actor);
            let children;
            try {
                children = actor.get_children();
            } catch (e) {
                return;
            }
            for (const child of children) {
                let classes = '';
                let name = '';
                try {
                    classes = `${child.style_class ?? ''}`;
                    name = `${child.name ?? ''}`;
                } catch (e) {
                    // 非 St 演员
                }
                if (classes.split(/\s+/).includes('dash-background'))
                    results.push(child);
                else
                    visit(child, depth + 1);

                if (classes.includes('dash') || name.includes('dash'))
                    candidates.push(`${name || '?'}[${classes}]`);
            }
        };
        for (const root of roots)
            visit(root, 0);

        if (results.length === 0)
            console.log(`[ubuntu-desktop-beautify] dock search found=0 roots=${roots.length} candidates=${candidates.slice(0, 15).join(' | ')}`);
        return results;
    }

    _setupDockGlass(bg) {
        const dash = bg.get_parent();
        if (!dash)
            return;

        const dashContainer = dash.get_children()
            .find(child => child.name === 'dashtodockDashContainer') ?? null;

        // 找到 Ubuntu Dock 的容器（dashtodockContainer），用于加下边距
        let dockContainer = dash;
        while (dockContainer && dockContainer.name !== 'dashtodockContainer')
            dockContainer = dockContainer.get_parent ? dockContainer.get_parent() : null;

        let state = this._dockGlass.get(bg);
        if (!state) {
            const shadow = new St.Widget({style_class: 'sb-shadow'});
            const blur = new St.Widget({style_class: 'sb-blur'});
            const tint = new St.Widget({style_class: 'sb-tint'});
            for (const layer of [shadow, blur, tint]) {
                layer.add_constraint(new Clutter.BindConstraint({
                    source: bg,
                    coordinate: Clutter.BindCoordinate.SIZE,
                }));
                layer.add_constraint(new Clutter.BindConstraint({
                    source: bg,
                    coordinate: Clutter.BindCoordinate.POSITION,
                }));
            }
            dash.add_child(shadow);
            dash.set_child_above_sibling(shadow, bg);
            dash.add_child(blur);
            dash.set_child_above_sibling(blur, shadow);
            dash.add_child(tint);
            dash.set_child_above_sibling(tint, blur);

            // Dock 空白处（图标以外）右键 → 打开本扩展设置面板。
            // tint 位于图标之下：图标上的右键仍归 Dock 自己处理，空白处的右键落到 tint。
            tint.reactive = true;
            tint.connect('button-press-event', (actor, event) => {
                if (event.get_button() === 3) {
                    this._openSettings();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });

            const holder = {_sbGlassBg: blur};
            const ids = [
                bg.connect('notify::height', () => this._syncDockGlassBg(bg)),
                bg.connect('notify::width', () => this._syncDockGlassBg(bg)),
                bg.connect('destroy', () => {
                    this._dockGlass?.delete(bg);
                }),
            ];
            const dockId = dockContainer
                ? dockContainer.connect('notify::height', () => this._syncDockGlassBg(bg))
                : 0;
            state = {
                bg, shadow, blur, tint, holder, ids,
                dash,
                dashContainer,
                iconBox: dash._box ?? null,
                dockContainer,
                dockId,
                baseOpacity: bg.opacity ?? 255,
                syncing: false,
            };
            this._dockGlass.set(bg, state);
        }

        this._syncDockGlassBg(bg);
    }

    _syncDockGlassBg(bg) {
        const state = this._dockGlass?.get(bg);
        if (!state || state.syncing)
            return;

        let width = 0;
        let height = 0;
        try {
            width = bg.width ?? 0;
            height = bg.height ?? 0;
        } catch (e) {
            return;
        }
        if (width <= 0 || height <= 0)
            return;

        state.syncing = true;
        try {
            const shortSide = Math.min(width, height);
            const cornerPct = this._settings?.get_int('corner-radius') ?? 50;
            const radius = Math.max(0, Math.round(shortSide * cornerPct / 100));
            const metrics = {
                scale: height / 44,
                height,
                radius,
                glassEdge: Math.max(4, Math.round(shortSide * 0.3)),
                glassRim: Math.max(1, Math.round(1.5 * Math.max(0.6, Math.min(1.5, height / 44)) * 100) / 100),
                glassTint: (this._settings?.get_int('glass-tint') ?? 9) / 100,
            };
            state.holder._metrics = metrics;

            const radiusStyle = `border-radius: ${radius}px;`;
            state.shadow.set_style(radiusStyle);
            state.blur.set_style(radiusStyle);
            state.tint.set_style(radiusStyle);

            // 给 Dock 图标行四周加留白：留白处不属于任何图标按钮，右键会落到 tint 上。
            // 原样式的左右留白是 10px、上下是 0，这里在此基础上叠加设置值。
            // Ubuntu Dock 会把 Dash 的首选尺寸夹死在当前值；放开后才能被 padding 撑大。
            // 注意：不能把最大尺寸设成 -1 —— Ubuntu Dock 的 Dash._adjustIconSize()
            // 在 _maxWidth/_maxHeight 都是 -1 时会直接 return，导致之后修改
            // dash-max-icon-size 永远不重算，图标大小冻结在启动值。用足够大的
            // 有限值即可：既不夹死 padding 撑出来的尺寸，又保留 DTD 的图标大小逻辑。
            if (state.dash && typeof state.dash.setMaxSize === 'function') {
                try {
                    state.dash.setMaxSize(16384, 16384);
                } catch (e) {
                    // 方法不可用
                }
            }

            const pad = this._settings?.get_int('dock-padding') ?? 18;
            const widthPad = this._settings?.get_int('dock-width') ?? 0;
            if (state.dashContainer) {
                try {
                    state.dashContainer.set_style(
                        `padding: ${pad}px ${pad + 10 + widthPad}px;`);
                } catch (e) {
                    // 容器已销毁
                }
            }

            const gap = this._settings?.get_int('dock-spacing') ?? 0;
            if (state.iconBox) {
                try {
                    state.iconBox.set_style(`spacing: ${gap}px;`);
                } catch (e) {
                    // 容器已销毁
                }
            }

            // Dock 下边距：DTD 在 notify::height 里把 translation_y 设为 -height，
            // 这里在其上再减去边距，让 Dock 浮起；仅底部停靠时生效。
            const bottomMargin = this._settings?.get_int('dock-bottom-margin') ?? 0;
            if (state.dockContainer) {
                try {
                    if (state.dockContainer.has_style_class_name('bottom') &&
                        typeof state.dockContainer.set_translation === 'function') {
                        const h = state.dockContainer.height ?? 0;
                        if (h > 0)
                            state.dockContainer.translation_y = -h - bottomMargin;
                    }
                } catch (e) {
                    // 演员已销毁
                }
            }

            this._applyGlassTo(state.holder);
            const ok = !!(state.holder._sbCapture ||
                (state.holder._sbEffects?.length > 0));

            [state.shadow, state.blur, state.tint].forEach(layer => layer.visible = ok);
            try {
                bg.opacity = ok ? 0 : (state.baseOpacity ?? 255);
            } catch (e) {
                // 演员已销毁
            }
        } finally {
            state.syncing = false;
        }
    }

    _ensureBmsDashSettings() {
        if (this._bmsDashSettings)
            return this._bmsDashSettings;
        try {
            const ext = Main.extensionManager.lookup('blur-my-shell@aunetx');
            const dir = ext?.path ? `${ext.path}/schemas` : null;
            if (!dir)
                return null;
            const source = Gio.SettingsSchemaSource.new_from_directory(
                dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source?.lookup(
                'org.gnome.shell.extensions.blur-my-shell.dash-to-dock', true);
            if (schema)
                this._bmsDashSettings = new Gio.Settings({settings_schema: schema});
        } catch (e) {
            this._bmsDashSettings = null;
        }
        return this._bmsDashSettings;
    }

    _setBmsDashBlur(disable) {
        const settings = this._ensureBmsDashSettings();
        if (!settings)
            return;
        try {
            if (disable) {
                if (this._bmsDashBlurSaved === null)
                    this._bmsDashBlurSaved = settings.get_boolean('blur');
                if (this._bmsDashBlurSaved && settings.get_boolean('blur'))
                    settings.set_boolean('blur', false);
            } else if (this._bmsDashBlurSaved !== null) {
                const saved = this._bmsDashBlurSaved;
                this._bmsDashBlurSaved = null;
                if (settings.get_boolean('blur') !== saved)
                    settings.set_boolean('blur', saved);
            }
        } catch (e) {
            // BMS 设置不可用
        }
    }

    _clearDockGlass() {
        this._setBmsDashBlur(false);
        if (!this._dockGlass)
            return;
        for (const bg of [...this._dockGlass.keys()])
            this._clearDockGlassFor(bg);
    }

    _clearDockGlassFor(bg) {
        const state = this._dockGlass?.get(bg);
        if (!state)
            return;
        this._dockGlass.delete(bg);

        for (const id of state.ids ?? []) {
            try {
                bg.disconnect(id);
            } catch (e) {
                // 已断开
            }
        }

        if (state.dockId && state.dockContainer) {
            try {
                state.dockContainer.disconnect(state.dockId);
            } catch (e) {
                // 已断开
            }
        }

        try {
            state.dashContainer?.set_style(null);
        } catch (e) {
            // 已销毁
        }

        try {
            state.iconBox?.set_style(null);
        } catch (e) {
            // 已销毁
        }

        try {
            // 恢复 DTD 自己的贴底位置
            if (state.dockContainer) {
                const h = state.dockContainer.height ?? 0;
                if (h > 0)
                    state.dockContainer.translation_y = -h;
            }
        } catch (e) {
            // 已销毁
        }

        this._removeGlassEffects(state.holder);

        try {
            bg.opacity = state.baseOpacity ?? 255;
        } catch (e) {
            // 演员已销毁
        }

        for (const layer of [state.shadow, state.blur, state.tint]) {
            try {
                layer.destroy();
            } catch (e) {
                // 已销毁
            }
        }
    }

    _applySettings() {
        if (!this._settings || !this._pill)
            return;

        this._updateClock();
        this._updateStats();
        this._startStatsTimer();
        this._applyAppearance();
        for (const bar of this._bars ?? [])
            this._applyGlassTo(bar.pill);
        for (const bubble of this._bubbles?.values() ?? [])
            this._applyGlassTo(bubble);
        this._updatePosition();
        this._applyPanelOverrides();
        this._applyDockGlass();
        this._applyPanelGlass();
        this._applyWindowGlass();
    }

    _applyPanelOverrides() {
        if (!this._settings)
            return;

        const dateMenu = Main.panel.statusArea.dateMenu;
        const clock = dateMenu?._clockDisplay;
        if (clock) {
            if (this._settings.get_boolean('hide-panel-clock'))
                clock.hide();
            else
                clock.show();
        }

        const vitals = Main.panel.statusArea.vitalsMenu;
        if (vitals) {
            if (this._settings.get_boolean('hide-vitals-panel'))
                vitals.hide();
            else
                vitals.show();
        }
    }

    async _loadGlassEffects() {
        if (!this._bmsActive)
            return;

        const bmsPath = Main.extensionManager?.lookup('blur-my-shell@aunetx')?.path;
        const base = bmsPath ? Gio.File.new_for_path(bmsPath).get_uri() : null;
        if (!base)
            console.log('[ubuntu-desktop-beautify] capture unavailable: blur-my-shell 路径未知');

        if (base) {
            try {
                const mod = await import(`${base}/effects/refraction/refraction.js`);
                this._RefractionEffect = mod.RefractionEffect ?? null;
            } catch (e) {
                console.log(`[ubuntu-desktop-beautify] refraction unavailable: ${e.message}`);
            }

            try {
                const mod = await import(`${base}/effects/corner/corner.js`);
                this._CornerEffect = mod.CornerEffect ?? null;
            } catch (e) {
                console.log(`[ubuntu-desktop-beautify] corner effect unavailable: ${e.message}`);
            }

            try {
                const mod = await import(`${base}/render/dynamic_surface.js`);
                this._DynamicPipeline = mod.DynamicPipeline ?? null;
            } catch (e) {
                console.log(`[ubuntu-desktop-beautify] capture unavailable: ${e.message}`);
            }
        }

        try {
            const appIndPath = Main.extensionManager?.lookup('ubuntu-appindicators@ubuntu.com')?.path
                ?? '/usr/share/gnome-shell/extensions/ubuntu-appindicators@ubuntu.com';
            const appIndUri = Gio.File.new_for_path(appIndPath).get_uri();
            const mod = await import(`${appIndUri}/indicatorStatusIcon.js`);
            this._getAppIndicatorIcons = mod.getAppIndicatorIcons ?? null;
        } catch (e) {
            console.log(`[ubuntu-desktop-beautify] appindicators unavailable: ${e.message}`);
        }

        if (!this._settings)
            return;
        for (const bar of this._bars ?? [])
            this._applyGlassTo(bar.pill);
        for (const bubble of this._bubbles?.values() ?? [])
            this._applyGlassTo(bubble);
        this._applyDockGlass();
        this._applyPanelGlass();
        this._applyWindowGlass();
    }

    _applyGlassTo(widget) {
        if (!widget || !widget._sbGlassBg)
            return;

        this._removeGlassEffects(widget);
        const metrics = widget._metrics ?? this._metrics ?? this._computeMetrics();

        if (!this._bmsActive)
            return;

        const bg = widget._sbGlassBg;
        // 面板玻璃的模糊/折射随 window-glass* 参数派生；
        // 气泡与 Dock 没有 glassBlur 字段，继续跟随全局 blur 开关。
        const wantBlur = typeof metrics.glassBlur === 'number'
            ? metrics.glassBlur > 0
            : (this._settings?.get_boolean('blur') ?? false);
        const wantRefraction = metrics.glassLiquid !== false;

        if (wantBlur && this._DynamicPipeline) {
            try {
                const dp = new this._DynamicPipeline(null, null, null, {
                    corner_radius: metrics.radius,
                });
                const actor = dp.create_actor('sb-capture');
                actor.x_align = Clutter.ActorAlign.FILL;
                actor.y_align = Clutter.ActorAlign.FILL;
                actor.x_expand = true;
                actor.y_expand = true;
                actor.add_constraint(new Clutter.BindConstraint({
                    source: bg,
                    coordinate: Clutter.BindCoordinate.SIZE,
                }));
                bg.add_child(actor);

                const content = dp.contentActor;
                const effects = [];

                const glassBlur = Math.max(0, metrics.glassBlur ?? 6);
                if (glassBlur > 0) {
                    const blur = new Shell.BlurEffect();
                    blur.radius = glassBlur;
                    blur.brightness = 1.0;
                    blur.mode = Shell.BlurMode.ACTOR;
                    content.add_effect(blur);
                    effects.push(blur);
                }

                if (wantRefraction && this._RefractionEffect) {
                    const refraction = new this._RefractionEffect({
                        strength: 1,
                        blur_radius: glassBlur / 3,
                        edge_size: metrics.glassEdge,
                        falloff: 1.25,
                        corner_radius: metrics.radius,
                        rim_width: metrics.glassRim,
                        rgb_fringing: 0.4,
                        gloss: 1,
                        specular_strength: 0.18,
                        edge_shadow: 0.45,
                        edge_glow: 0.75,
                        tint: metrics.glassTint,
                        tint_color: [0.08, 0.08, 0.10, 1],
                        shadow: 0.3,
                        opacity_factor: 1,
                    });
                    content.add_effect(refraction);
                    effects.push(refraction);
                }

                if (this._CornerEffect) {
                    const corner = new this._CornerEffect({radius: metrics.radius});
                    content.add_effect(corner);
                    effects.push(corner);
                }

                widget._sbCapture = {dp, actor, content, effects};
                return;
            } catch (e) {
                console.log(`[ubuntu-desktop-beautify] capture glass unavailable: ${e.message}`);
                this._removeGlassEffects(widget);
            }
        }

        if (!wantRefraction || !this._RefractionEffect)
            return;

        try {
            widget._sbEffects = [];
            const glassBlur = Math.max(0, metrics.glassBlur ?? 6);

            const refraction = new this._RefractionEffect({
                strength: 1,
                blur_radius: glassBlur / 3,
                edge_size: metrics.glassEdge,
                falloff: 1.25,
                corner_radius: metrics.radius,
                rim_width: metrics.glassRim,
                rgb_fringing: 0.4,
                gloss: 1,
                specular_strength: 0.18,
                edge_shadow: 0.45,
                edge_glow: 0.75,
                tint: metrics.glassTint,
                tint_color: [0.08, 0.08, 0.10, 1],
                shadow: 0.3,
                opacity_factor: 1,
            });
            bg.add_effect(refraction);
            widget._sbEffects.push(refraction);

            if (this._CornerEffect) {
                const corner = new this._CornerEffect({radius: metrics.radius});
                bg.add_effect(corner);
                const sync = () => {
                    corner.width = bg.width;
                    corner.height = bg.height;
                };
                const id1 = bg.connect('notify::width', sync);
                const id2 = bg.connect('notify::height', sync);
                widget._sbCornerSignals = [id1, id2];
                sync();
                widget._sbEffects.push(corner);
            }

            if (widget._sbEffects.length === 0)
                this._removeGlassEffects(widget);
        } catch (e) {
            console.log(`[ubuntu-desktop-beautify] glass unavailable: ${e.message}`);
            this._removeGlassEffects(widget);
        }
    }

    _removeGlassEffects(widget) {
        if (!widget)
            return;

        if (widget._sbCapture) {
            for (const effect of widget._sbCapture.effects ?? []) {
                try {
                    widget._sbCapture.content.remove_effect(effect);
                } catch (e) {
                    // 已移除
                }
            }
            try {
                widget._sbCapture.actor.destroy();
            } catch (e) {
                // 已销毁
            }
            widget._sbCapture = null;
        }

        for (const id of widget._sbCornerSignals ?? []) {
            try {
                widget._sbGlassBg?.disconnect(id);
            } catch (e) {
                // 已断开
            }
        }
        widget._sbCornerSignals = null;

        for (const effect of widget._sbEffects ?? []) {
            try {
                widget._sbGlassBg?.remove_effect(effect);
            } catch (e) {
                // 已移除
            }
        }
        widget._sbEffects = null;
    }

    _syncIndicatorBubbles() {
        if (!this._getAppIndicatorIcons || !this._box)
            return;

        let icons;
        try {
            icons = this._getAppIndicatorIcons();
        } catch (e) {
            return;
        }

        const active = new Set();

        for (const icon of icons) {
            const indicator = icon?._indicator;
            if (!indicator)
                continue;

            this._watchIndicatorIcon(indicator);

            const attention = indicator.status === 'NeedsAttention' ||
                this._isIndicatorBlinking(indicator);
            let count = 0;
            const label = indicator.label;
            if (label) {
                const parsed = parseInt(label, 10);
                if (Number.isFinite(parsed))
                    count = parsed;
            }

            if (!attention && count <= 0)
                continue;

            active.add(indicator);
            this._ensureIndicatorBubble(indicator, icon, count);
        }

        for (const indicator of [...this._indicatorBubbles.keys()]) {
            if (!active.has(indicator))
                this._removeIndicatorBubble(indicator);
        }
    }

    // 有的托盘应用（如微信）不按 SNI 规范把 Status 置为 NeedsAttention，
    // 而是高频切换图标帧表示「有新消息」。这里统计图标切换信号，
    // 短时间内的连续切换视为提醒状态；切换停止后自动取消。
    _watchIndicatorIcon(indicator) {
        if (this._indicatorSignals.has(indicator))
            return;

        const proxy = indicator._proxy;
        if (!proxy)
            return;

        const id = proxy.connect('g-signal', (_proxy, _sender, signal) => {
            if (signal !== 'NewIcon' && signal !== 'NewAttentionIcon')
                return;

            const now = GLib.get_monotonic_time() / 1000;
            let times = this._indicatorBlink.get(indicator);
            if (!times) {
                times = [];
                this._indicatorBlink.set(indicator, times);
            }
            times.push(now);
            if (times.length > 24)
                times.shift();

            // 首次跨过提醒阈值时立刻刷新一次，不必等统计定时器
            if (!this._indicatorBubbles.has(indicator) &&
                this._isIndicatorBlinking(indicator))
                this._syncIndicatorBubbles();
        });
        this._indicatorSignals.set(indicator, [proxy, id]);
    }

    _isIndicatorBlinking(indicator) {
        const times = this._indicatorBlink.get(indicator);
        if (!times || times.length < 5)
            return false;

        const now = GLib.get_monotonic_time() / 1000;
        let recent = 0;
        for (let i = times.length - 1; i >= 0 && now - times[i] <= 3000; i--)
            recent++;

        return recent >= 5;
    }

    _ensureIndicatorBubble(indicator, icon, count) {
        const existing = this._indicatorBubbles.get(indicator);
        if (existing) {
            existing._source.count = count > 0 ? count : 1;
            existing.updateCount();
            return;
        }

        // 有的应用（微信）只提供像素图、不提供 gicon；退而用 SNI Id
        // （如 wechat）当主题图标名，比通用信息图标更容易辨认。
        const gicon = icon?._icon?.gicon ?? null;
        let iconName = (indicator.icon ?? {}).name || null;
        if (!gicon && !iconName) {
            try {
                const id = indicator.id;
                if (id && this._iconTheme.has_icon(id))
                    iconName = id;
            } catch (e) {
                // 取不到主题图标就继续用通用图标
            }
        }

        const fakeSource = {
            icon: gicon,
            iconName,
            title: indicator.accessibleName || indicator.title || '应用',
            count: count > 0 ? count : 1,
        };

        const bubble = new AppBubble(fakeSource);
        bubble.applyMetrics(this._metrics ?? this._computeMetrics());
        this._openPrefsFromActor(bubble);
        bubble.connect('clicked', () => {
            try {
                Promise.resolve(
                    indicator.open(0, 0, global.get_current_time())
                ).catch(() => {});
            } catch (e) {
                try {
                    icon.menu?.toggle();
                } catch (e2) {
                    // 没有菜单就什么都不做
                }
            }
        });

        bubble.set_pivot_point(0.5, 0.5);
        bubble.opacity = 0;
        bubble.set_scale(0.7, 0.7);
        this._box.add_child(bubble);
        bubble.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._applyGlassTo(bubble);
        this._indicatorBubbles.set(indicator, bubble);
        console.log(`[ubuntu-desktop-beautify] + tray ${fakeSource.title} ×${fakeSource.count}`);
    }

    _removeIndicatorBubble(indicator) {
        const bubble = this._indicatorBubbles.get(indicator);
        if (!bubble)
            return;

        this._indicatorBubbles.delete(indicator);
        bubble.ease({
            opacity: 0,
            scale_x: 0.7,
            scale_y: 0.7,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                this._removeGlassEffects(bubble);
                try {
                    bubble.destroy();
                } catch (e) {
                    // 已销毁
                }
            },
        });
        console.log('[ubuntu-desktop-beautify] - tray');
    }

    _panelIsOnScreen() {
        const pb = Main.layoutManager.panelBox;
        if (!pb)
            return false;
        const top = (pb.y ?? 0) + (pb.translation_y ?? 0);
        return pb.visible && (pb.opacity ?? 255) > 0 && (top + (pb.height ?? 0)) > 1;
    }

    _onPanelStateChanged() {
        const onScreen = this._panelIsOnScreen();
        if (onScreen === this._panelOnScreen)
            return;
        this._panelOnScreen = onScreen;
        this._updatePosition(true);
    }

    _updatePosition(animate = false) {
        if (!this._box)
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const width = this._box.width ?? 0;
        const offset = this._settings?.get_int('top-offset') ?? 0;
        const x = Math.round(monitor.x + (monitor.width - width) / 2);
        const panelHeight = Main.layoutManager.panelBox?.height ?? 0;
        const y = this._panelOnScreen
            ? monitor.y + panelHeight + 8
            : monitor.y + offset;

        if (animate && Math.abs(this._box.y - y) > 0.5) {
            this._box.ease({
                x, y,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._box.set_position(x, y);
        }

        for (const bar of this._bars ?? []) {
            if (bar.primary || !bar.monitor || !bar.box)
                continue;
            const barWidth = bar.box.width ?? 0;
            const barX = Math.round(bar.monitor.x + (bar.monitor.width - barWidth) / 2);
            // 副屏没有 GNOME 顶栏，始终用 top-offset
            const barY = bar.monitor.y + offset;
            if (animate && Math.abs(bar.box.y - barY) > 0.5) {
                bar.box.ease({
                    x: barX, y: barY,
                    duration: 180,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } else {
                bar.box.set_position(barX, barY);
            }
        }

        if (Main.messageTray?.visible)
            this._updateBannerOffset();
    }

    _updateBannerOffset() {
        const bin = Main.messageTray?._bannerBin;
        if (!bin || !this._box)
            return;
        const bottom = Math.round(this._box.y + this._box.height);
        bin.translation_y = bottom + 10;
    }

    _onTrayVisibilityChanged() {
        const bin = Main.messageTray?._bannerBin;
        if (!bin)
            return;
        if (Main.messageTray.visible)
            this._updateBannerOffset();
        else
            bin.translation_y = 0;
    }

    _updateVisibility() {
        if (!this._box)
            return;

        const overviewVisible = Main.overview?.visible ?? false;
        const locked = Main.sessionMode?.isLocked ?? false;
        const panelVisible = this._panelOnScreen ?? false;
        const show = !overviewVisible && !locked;

        console.log(`[ubuntu-desktop-beautify] vis panel=${panelVisible} overview=${overviewVisible} locked=${locked} show=${show} prev=${this._visible}`);

        if (this._visible === show)
            return;

        const first = this._visible === null;
        this._visible = show;

        for (const box of this._allBoxes()) {
            if (first && !show) {
                box.set_opacity(0);
                box.hide();
            } else if (show) {
                box.show();
                box.ease({
                    opacity: 255,
                    duration: 180,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } else {
                box.ease({
                    opacity: 0,
                    duration: 140,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onComplete: () => {
                        if (this._visible === false)
                            box.hide();
                    },
                });
            }
        }
    }
}
