# Ubuntu 桌面美化

GNOME Shell 46 桌面美化扩展（UUID：`ubuntu-desktop-beautify@qiansenwei`），把原先的「状态气泡」扩展与独立设置应用合并为一个项目，统一用一个设置窗口调整：

- **顶部状态气泡**：苹果风磨砂「液态玻璃」胶囊，显示时间与顶栏同款性能数据，右侧按应用分组显示通知气泡。
- **托盘提醒**：微信等托盘应用进入 attention 状态或图标高频闪烁时生成提醒气泡，点击打开对应窗口。
- **Dock 液态玻璃**：Ubuntu Dock 复用同一套捕获 + 折射 + 圆角管线；可调位置、图标居中、是否铺满屏幕、Dock 宽度、图标大小、留白与间距。
- **面板液态玻璃**：GNOME 顶栏背景也可切换为液态玻璃，窗口内容会透过顶栏显示；染色浓度、圆角、边缘折射、模糊强度四组参数与气泡、Dock 完全独立。
- **窗口液态玻璃**：应用窗口背景变为半透明液态玻璃（Blur my Shell 应用窗口模糊 + Liquid Glass 管线）；不透明度、圆角、是否液态折射可单独调。
- **一套设置应用**：所有数值都用**拖拽滑杆**调整，改动即时写入 GSettings 并生效。

> 这是 `status-bubbles@qiansenwei` 的合并继任版本。安装脚本会自动把旧版配置迁移到新 schema，并禁用旧的同名扩展。

## 依赖

| 组件 | 作用 | 是否必需 |
|---|---|---|
| [Blur my Shell](https://extensions.gnome.org/extension/3193/blur-my-shell/)（`blur-my-shell@aunetx`） | 背景捕获、折射 shader、圆角 shader、painted-view 跟踪 | 必需（关闭后退化为无模糊的清晰折射） |
| Ubuntu Dock / dash-to-dock | Dock 本体与位置、图标大小等设置 | Dock 玻璃需要 |
| Vitals（`Vitals@CoreCoding.com`） | 顶栏性能传感器；气泡镜像其当前显示项 | 可选，缺失时回退到自带 `/proc`、`/sys` 采样 |
| Ubuntu AppIndicators（`ubuntu-appindicators@ubuntu.com`） | 微信等托盘应用提醒 | 可选 |

## 安装

```bash
git clone https://github.com/KryieNaruto/ubuntu-desktop-beautify.git
cd ubuntu-desktop-beautify
./install.sh          # 安装扩展到 ~/.local/share/gnome-shell/extensions，并安装设置应用
./restart-shell.sh    # 重启 GNOME Shell（X11：SIGHUP 后由 systemd 拉起，界面会短暂断开）
```

安装后扩展会立即启用；`extension.js` 的改动必须重启 Shell（ESM 模块缓存不会因 disable/enable 失效）。只改 `stylesheet.css` 时可以切换深浅色触发热重载：

```bash
gsettings set org.gnome.desktop.interface color-scheme 'default'
gsettings set org.gnome.desktop.interface color-scheme 'prefer-dark'
```

卸载：

```bash
./uninstall.sh
```

## 设置

推荐使用独立设置应用（应用列表搜索「Ubuntu 桌面美化设置」）：

```bash
ubuntu-desktop-beautify-settings
```

在气泡或 Dock 图标以外的留白处右键也会直接打开它。扩展自带的偏好页仍可用：

```bash
gnome-extensions prefs ubuntu-desktop-beautify@qiansenwei
```

### 主要设置项

| 键 | 默认 | 说明 |
|---|---|---|
| `blur` | true | 开启 BackdropCapture 磨砂玻璃；关闭则用清晰折射版 |
| `show-clock` | true | 显示时间 |
| `show-cpu` / `show-mem` / `show-temp` / `show-net` | true | 按 Vitals 传感器类型过滤性能项 |
| `stats-interval` | 2 | 刷新间隔（秒，1~10） |
| `bubble-scale` | 115 | 顶部气泡整体缩放百分比（70~200） |
| `corner-radius` | 50 | 圆角占气泡高度百分比（0~50），顶部气泡与 Dock 共用 |
| `group-spacing` | 10 | 主气泡与通知气泡的水平间距（像素） |
| `glass-tint` | 9 | 玻璃染色强度百分比（0~40），顶部气泡与 Dock 共用 |
| `top-offset` | 12 | 顶栏隐藏时胶囊距顶部距离（像素） |
| `hide-panel-clock` | true | 隐藏顶栏自带时钟 |
| `hide-vitals-panel` | false | 隐藏顶栏 Vitals 数字 |
| `dock-glass` | true | Dock 使用与气泡相同的液态玻璃背景 |
| `dock-padding` | 18 | Dock 图标四周额外留白（像素，0~40） |
| `dock-spacing` | 0 | Dock 图标之间的额外间距（像素，0~40） |
| `dock-bottom-margin` | 0 | Dock 与屏幕底边的距离（像素，0~40） |
| `dock-width` | 0 | Dock 图标行左右各额外加宽（像素，0~200），需关闭「铺满屏幕」 |
| `panel-glass` | false | 顶栏使用液态玻璃背景 |
| `panel-glass-tint` | 9 | 面板玻璃染色浓度百分比（0~40） |
| `panel-glass-radius` | 0 | 面板玻璃圆角占面板高度的百分比（0~50） |
| `panel-glass-edge` | 8 | 面板玻璃边缘折射带厚度（像素，2~30） |
| `panel-glass-blur` | 6 | 面板背景模糊半径（0~20，0 = 不模糊） |
| `window-glass` | false | 应用窗口背景使用半透明液态玻璃 |
| `window-glass-opacity` | 84 | 窗口不透明度百分比（40~100），越低越透明 |
| `window-glass-radius` | 15 | 窗口玻璃圆角（像素，0~30） |
| `window-glass-liquid` | true | 使用 BMS Liquid Glass 管线（折射+噪点）；关闭为普通磨砂 |
| （Ubuntu Dock）`dock-position` | BOTTOM | Dock 位置：LEFT / RIGHT / BOTTOM / TOP |
| （Ubuntu Dock）`always-center-icons` | true | 图标在 Dock 中居中（铺满屏幕时生效） |
| （Ubuntu Dock）`extend-height` | false | Dock 是否占满整条屏幕边缘；关闭后是居中悬浮条，`dock-width` 才生效 |
| （Ubuntu Dock）`dash-max-icon-size` | 64 | Dock 图标大小（像素，16~64） |

## 文件结构

```text
ubuntu-desktop-beautify/
├─ ubuntu-desktop-beautify@qiansenwei/   扩展本体
│  ├─ extension.js                        气泡、玻璃、通知/托盘气泡、Dock 玻璃
│  ├─ prefs.js                            扩展自带偏好页
│  ├─ stylesheet.css                      sb-* 样式
│  ├─ metadata.json
│  └─ schemas/                            GSettings schema
├─ settings/                              独立 GTK4 / libadwaita 设置应用
│  ├─ ubuntu_desktop_beautify_settings.py
│  ├─ ubuntu-desktop-beautify-settings    启动器（安装到 ~/.local/bin）
│  ├─ ubuntu-desktop-beautify-settings.desktop
│  └─ ubuntu-desktop-beautify-settings.svg
├─ install.sh / uninstall.sh / restart-shell.sh
└─ README.md
```

## 已知限制

- GNOME St 没有 web 的 `backdrop-filter` / SVG 位移贴图，玻璃效果用 Blur my Shell 捕获 + shader 近似，颜色比 web 版稍灰。
- 背景刷新按 100ms 节流（约 10fps）；软件渲染下多显示器会有额外 CPU 开销，静止时回到基线。
- 通知气泡只统计 GNOME 消息托盘；微信等只改托盘 attention 的应用通过 SNI 状态或图标闪烁启发式生成气泡，角标固定显示 1/红点。
- 图标闪烁检测是启发式，下载进度、同步动画等其他持续动画图标可能误报。
- GNOME 每个应用最多保留 3 条通知，消息角标最大 3。
- 圆角模糊/折射依赖 Blur my Shell 的私有实现，升级后路径或 API 可能变化；扩展已做动态 import + 失败降级。
- 窗口液态玻璃由 Blur my Shell 的「应用窗口」模糊实现：它把所有窗口整体设为半透明并在窗口背后做模糊/折射，因此窗口里的文字与图片也会一起变半透明；不支持逐窗口定制（Blur my Shell 自己的黑白名单除外）。

## 历史

本项目由 `status-bubbles@qiansenwei`「状态气泡」扩展及其独立设置应用合并而来，保持原有 schema 中的全部键，并新增 Dock 位置、图标居中、铺满屏幕与 Dock 宽度设置。