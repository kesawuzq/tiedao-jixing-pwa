# 《铁道纪行》离线网页应用（PWA）设计规范

- **文档日期**：2026-12-31
- **项目名称**：《铁道纪行》（独立新项目，与原《阿文的铁道大纪行》iOS 1.0 构建 9 及 Windows 1.1.0 完全分离）
- **项目根目录**：`d:\Users\admin\Documents\铁道纪行\铁道纪行_PWA\`
- **版本号**：`1.0.0`（PWA 构建 1；完整继承 Windows `1.1.0` 的全国联络线补全与 4 项防断线能力）
- **目标平台**：iPhone 16 Pro 竖屏（Safari「添加到主屏幕」全屏独立运行）、iPad 第十代横屏（`>= 880px` 自动切换左栏布局），兼顾桌面浏览器访问
- **部署目标**：Cloudflare Pages（纯静态托管 + 2 个轻量可选 Pages Functions 代理跨域联网查询）

---

## 1. 设计目标与严格边界

### 1.1 核心目标
1. **彻底摆脱 Mac 与 7 天免费签名限制**：纯静态全离线 PWA，在 Windows 上开发更新并推送后，iPhone 刷新即可升级，永久不过期、无需 Xcode。
2. **尽可能 1:1 复刻原 iOS 界面与体验**：沿用原 iOS 1.0（构建 9）藏青玻璃风格、页眉插画与双层蓝票动效、底部四标签胶囊 + 圆形 `+` 按钮、iPad 横屏左侧栏、60fps 触控地图、五档热力图与底部抽屉手感。
3. **保留全部核心功能**：
   - 全国铁路底图（国铁 / 私铁 / 粤港澳细节 / 高清地形 / 未开通虚线）
   - 继承 `1.1.0` 的 74 条全国联络线、142 个接轨点、29 条客货共线快铁白名单及 4 项防断线能力（站名内部空格清理、17 组历史更名站别名、未收录中间站跨站桥接、跨线推荐细分与「一键应用推荐」）
   - 完整 168,074 条历史时刻库（247,345 条车次别名、2,488 份日历、228 个版本、21 条覆盖记录、40 条调图年表）、K841–K844 往返切换、2014 凯里候选、Z170/Z167 双版地图对比、区间轨迹预览
   - 按需离线 **拍照识票 / 选照片识票**（基于 `onnxruntime-web` WASM 运行 PP-OCRv4 中文模型，零上传隐私保护）
   - 可选联网能力（RailLog 缺失停站拉取、RailGo / Open CRH 车型查询），经 Cloudflare Pages Functions 代理解决浏览器 CORS
   - 完全兼容原 iOS / Windows 的 `journeys-v1.json`（Swift `Archive v1`）导入与导出
4. **严格保护既有工程与个人数据**：
   - 原 `阿文的铁道大纪行_1.0-9_开发交接_20261228\` 目录下的 iOS 工程与 `RailJournal/` 资源文件**只读不改**。
   - 不读取、不打包、不修改本机 `%LOCALAPPDATA%\阿文的铁道大纪行\journeys-v1.json`。

### 1.2 与原原生 iOS 的明确边界
- **iCloud 文件夹静默自动同步**：iOS Safari 沙盒不允许网页在后台静默读写系统 iCloud 文件夹，改为**一键导出 / 导入合并 `journeys-v1.json`**（用户在 iPhone 上可一键存入或从「文件 → iCloud 云盘」读取，与旧手机及 Windows `1.1.0` 无缝互通）。
- **相机与相册权限**：通过标准 `<input type="file" accept="image/*" capture="environment">` 与多选相册（最多 12 张）唤起系统相机/相册；模型首次点击「拍照识票」时按需下载并缓存至手机本地。
- **浏览器存储配额**：启动时主动请求 `navigator.storage.persist()` 降低 Safari 自动清理离线缓存与 `IndexedDB` 数据的风险，并在「设置与备份」页显式展示已用缓存大小与定期导出提醒。

---

## 2. 品牌、图标与 PWA 壳层规范

- **应用名称**：`铁道纪行`（`manifest.webmanifest` 的 `name` / `short_name`、`<title>`、`apple-mobile-web-app-title` 统一使用「铁道纪行」）。
- **新图标设计（原图标黑白反转）**：
  - 源图（只读）：`..\阿文的铁道大纪行_1.0-9_开发交接_20261228\RailJournal\Assets.xcassets\AppIcon.appiconset\Rail.png`（黑底 + 钛银动车车头与路徽）。
  - 反转规则：由构建脚本 `tools/build_pwa_data.py` 使用 Python/Pillow 按像素灰度反转并做高对比度收束——原黑色背景与车身变为**纯白 `#FFFFFF`**，原银色镀铬线条、车灯与中央路徽变为**曜石黑/深石墨金属色**，保留原有金属明暗过渡层次，确保在 iPhone 桌面深浅壁纸下均清晰辨识。
  - 输出规格：
    - `public/icons/apple-touch-icon.png`（180×180，纯白不透明底，供 iOS 添加到主屏幕）
    - `public/icons/icon-192.png`（192×192，PWA manifest）
    - `public/icons/icon-512.png`（512×512，PWA manifest，`purpose: "any maskable"`）
    - `public/icons/favicon.png`（64×64）
- **PWA 清单与 iOS 元信息**：
  - `display: "standalone"`, `orientation: "any"`, `background_color: "#F2F5FA"`, `theme_color: "#15366B"`
  - `viewport-fit=cover`，全界面使用 `env(safe-area-inset-top/right/bottom/left)` 适配 iPhone 16 Pro 灵动岛与底部横条
  - `apple-mobile-web-app-capable="yes"`, `apple-mobile-web-app-status-bar-style="black-translucent"`

---

## 3. 视觉与交互规范（1:1 复刻原 iOS）

### 3.1 色彩与玻璃质感
- 严格沿用 `RailJournal/Style.swift`：
  - 主色藏青 `navy`: `#15366B`
  - 正文深墨 `ink`: `#10274C`
  - 次要文字 `subtle`: `#516581`
  - 画布底色 `paper`: `#F2F5FA`
  - 浅蓝衬底 `blueWash`: `#DFE9F8`
  - 强调赭石 `ochre`: `#A65810`
  - 已乘足迹 `#7137E8`（带白色外描边，正反及重叠区间只亮一次）
  - 热力图五档：`1` `#819BFA`、`2–5` `#5956EE`、`6–10` `#6726BF`、`11–20` `#9C1BE5`、`21+` `#E01CFA`
  - 国铁线网：高铁红、普速深灰、城际蓝；未开通虚线
  - 禁止使用绿色作为主色
- 液态玻璃（Liquid Glass）：`backdrop-filter: blur(22px) saturate(180%)` + 半透明白底 `rgba(255, 255, 255, 0.72)` + `1px` 高光内描边与柔和阴影。

### 3.2 响应式双端布局
- **iPhone 竖屏（默认，宽度 < 880px 或竖屏）**：
  - 顶部：`Masthead`（国铁/私铁动漫正面车头、C 款紫色 `FootprintsMark`、双层 `BlueTicketMark` 扇形展开动效——前广州→深圳、后广州→都匀）+ 右侧搜索/设置圆形玻璃按钮；下方胶囊图例（高铁/普速/城际/未开通/已乘，或私铁模式下已开通/未开通/已乘）。
  - 底部悬浮栏：四标签玻璃胶囊（`国铁线网图` / `私铁线网图` / `我的足迹` / `车票夹`）配滑动高亮底胶囊 + 独立右侧 `#15366B` 圆形 `+` 新增按钮。
  - 地图右下角：`+/-` 放大缩小胶囊 + `全国`/`全网` 视野复位胶囊；左下角 `© OpenStreetMap · ODbL` 胶囊按钮（点击进设置）。
  - 全部弹窗（搜索、车次查询、车票编辑器、选线器、识票、车票详情、热力列表、统计、设置）均采用 iOS 风格底部抽屉（Sheet），带顶部抓手条与惯性滚动。
- **iPad 横屏（`width >= 880px && width > height`）**：
  - 自动切换为左侧 `min(390px, 32vw)` 圆角 `34px` 液态玻璃常驻栏（在私铁模式下显示广东城际与深铁城际索引；其余模式显示车票夹、`SummaryBanner` 含 `ScenicRail` 与红金侧面列车进场动效、`新增行程` 醒目按钮），右侧铺满地图与悬浮搜索/图例胶囊。

### 3.3 触控地图交互（60fps Canvas 2D）
- 双缓冲 Canvas 2D，支持 DPR 高清渲染。
- 单指拖拽与松手惯性、双指围绕中点捏合缩放（支持防误触拦截 Safari 页面级缩放）、双击放大。
- 轻点车站弹出操作卡片：`从这里出发`、`到达这里`、`查看经过线路`。
- 轻点线路高亮并可打开站序表弹窗（广九线/广深线异名可查、私铁含机前段/前皇段/深大/深惠）。
- 热力图模式下轻点亮线直接打开「区间次数」抽屉查看双向频次、日期、车型及对应车票。
- 单张车票聚焦模式显示 `起 · 站名`（藏青）/ `终 · 站名`（亮蓝紫）徽标与多方向避让经停标注。

---

## 4. 目录结构与模块划分

```text
铁道纪行_PWA/
├── docs/superpowers/specs/
│   └── 2026-12-31-tiedao-jixing-pwa-design.md
├── tools/
│   ├── build_pwa_data.py        # 只读读取原 RailJournal 与 ExtraJunctions，构建全部静态资源
│   └── serve_local.py           # 本地只读预览服务（127.0.0.1，可选 --lan 供真机 Wi-Fi 实测）
├── functions/api/               # Cloudflare Pages Functions（可选代理，解决浏览器 CORS）
│   ├── raillog-stops.js         # 仅代理 api.raillog.top 停站读取
│   └── rolling-stock.js         # 仅代理 api.railgo.dev 与 crh.lihugang.top 车型查询
├── tests/
│   └── core.test.mjs            # Node 24 原生测试（路由、防断线、时刻、Archive v1 兼容性）
└── public/                      # 可直接部署到 Cloudflare Pages 的纯静态根目录
    ├── index.html
    ├── manifest.webmanifest
    ├── sw.js                    # Service Worker 分级离线缓存与版本更新提示
    ├── icons/                   # 反转生成的 apple-touch-icon / 192 / 512 / favicon
    ├── assets/                  # WebP 轻量化地形与 5 张高清透明素材
    ├── css/
    │   └── app.css              # Liquid Glass 样式与 iPhone/iPad 响应式布局
    ├── js/
    │   ├── models.js            # Journey / SavedTrack / Archive v1 编解码与站名清洗
    │   ├── storage.js           # IndexedDB、persist 请求、30 天误删恢复、备份导入导出
    │   ├── routing_engine.js    # AtlasEngine 纯 JS 移植（含 74 条联络线、29 客货共线、防断线）
    │   ├── timetable_engine.js  # 时刻分片按需加载、精准日期窗、往返与 Z170 对比、离线全量包
    │   ├── ocr_engine.js        # 按需加载 onnxruntime-web + PP-OCRv4 与票面解析
    │   ├── stock_client.js      # 车型/车组查询（30 分钟内存缓存 + 离线降级手填）
    │   ├── map_renderer.js      # 60fps 触控 Canvas 2D 双缓冲渲染器
    │   ├── app.js               # 启动编排、状态管理与 SW 更新通知
    │   └── ui/
    │       ├── shell.js         # 布局切换、页眉、底栏、底部抽屉组件
    │       ├── wallet.js        # 车票夹、左滑红叉删除确认、车票详情、统计
    │       ├── editor.js        # 新增/编辑行程、历史时刻一键带入、跨线推荐一键应用
    │       ├── route_picker.js  # 手动指定联络线/经由站、分段选线（经接轨点可达）
    │       ├── train_finder.js  # 车次查询、K841-K844 往返、Z170/Z167 对比、调图年表
    │       ├── scanner.js       # 拍照/多选相册离线识票与核对入夹队列
    │       ├── heatmap_stats.js # 五档热力图开关、区间次数检索与定位、足迹统计
    │       └── settings.js      # 备份导入导出、全量时刻离线缓存、OCR 模型管理、版本与致谢
    └── data/
        ├── meta.json            # 车站、线路、粤港澳私铁元数据、17 组别名、投影边界
        ├── geom-0.bin           # LOD 0 全国概览几何（gzip ~250 KB）
        ├── geom-1.bin           # LOD 1 中景几何
        ├── geom-2.bin           # LOD 2 精细几何
        ├── routing.json         # 物理道岔邻接图、额外联络线、客货共线白名单、Corridors/RailRoutes/Junctions
        ├── timetable/
        │   ├── manifest.json    # 分片索引、版本列表、总大小
        │   ├── revisions.json   # 40 条调图年表
        │   ├── calendars.json   # 2,488 份运行日历
        │   ├── special.json     # 21 条 overrides（K841-K844/K831/Z170 等）与特殊版本
        │   └── shards/          # 按车次首字符/数字段拆分的压缩友好 JSON 分片
        └── ocr/                 # 仅首次点击「拍照识票」时按需下载，不进入首屏缓存
            ├── ch_PP-OCRv4_det_infer.onnx   (4.53 MB)
            ├── ch_PP-OCRv4_rec_infer.onnx   (10.35 MB)
            ├── ch_ppocr_mobile_v2.0_cls_infer.onnx (0.56 MB)
            ├── ppocr_keys_v1.txt
            └── ort/             # onnxruntime-web WASM 与 JS 引导文件
```

---

## 5. 离线数据构建与轻量化策略

`tools/build_pwa_data.py` 以**完全只读**方式读取：
- `..\阿文的铁道大纪行_1.0-9_开发交接_20261228\RailJournal\Atlas.bin`、`Corridors.json`、`RailRoutes.json`、`Junctions.json`、`Passenger.json`、`Revisions.json`、`Timetable.sqlite`、`Relief.png` 与 6 张 PNG 素材
- `..\阿文的铁道大纪行_1.0-9_开发交接_20261228\WindowsApp\data\ExtraJunctions.json`
- Python 已安装的 `rapidocr_onnxruntime` 内置 3 个 ONNX 模型及字典文件

关键体积控制（保证首屏秒开、Cloudflare Pages 单文件远小于 25 MB 限制）：
1. **图片转 WebP**：`Relief.png`（3.28 MB）与 5 张高清素材（合计 ~6.8 MB）转高质量 WebP（保留透明通道），总计压缩至 ~1.5 MB 左右。
2. **几何二进制 LOD 0/1/2**：沿用 `WindowsApp` 的紧凑二进制格式，首屏仅加载 `meta.json` + `geom-0.bin`（GZip/Brotli 后约 250–350 KB），缩放时按需补载 `geom-1.bin`、`geom-2.bin`。
3. **时刻库前缀分片**：按车次首字符（大字母 `G` / `C` / `D` / `K` / `T` / `S` / `V` / `Y` / `Z` 再按次位数字细分 0–9，其余归入 `num-*.json` / `other.json`）拆分 `runs` 与 `aliases`，保证**每个分片体积控制在数百 KB 以内**。查 `K6`（如广州南—南宁东或其他历代 K6 相关车次）时只需拉取单个 `K6` 分片，查询响应 < 100 ms 并写入 Cache Storage；设置页提供「下载全量离线时刻库」一键预缓存全部 `shards/`（附进度条），完成后彻底断网也可查全国 168,074 条记录。
4. **OCR 模型按需拉取**：`data/ocr/` 总计 15.4 MB（不含 WASM），**绝不在首次打开网页或 SW install 阶段预加载**；用户首次进入「拍照识票」时提示大小与进度并写入 Cache Storage。

---

## 6. 核心引擎设计细节

### 6.1 数据模型与 Swift `Archive v1` 兼容（`models.js` / `storage.js`）
- `Journey` 字段、枚举值（`kind`: `0=普速 / 1=高铁 / 2=城际`、`precision`、`dayText` 等）与时间戳纪元严格对齐 Swift `JSONEncoder` 默认纪元（`2001-01-01T00:00:00Z`），确保导出的 `journeys-v1.json` 可直接被原 iOS App 和 Windows `1.1.0` 读取，反之亦然。
- `SavedTrack.Piece.points` 使用完全一致的 Little-Endian `Int32` 量化折线编解码（`x*100 << 1 | moveToFlag`），并支持导出时 `shapes` 池化去重。
- `stationKey()` 统一去除所有半角/全角内部空白与末尾「站」字（修复 `佛山  西`、`广州  白云` 等 29 种带空格站名）。
- `IndexedDB`（库名 `tiedao_jixing_v1`）：存储 `journeys`、`removed`（删除墓碑）、`recovery`（30 天误删恢复）、`raillog_cache`（联网拉取的停站缓存）、`prefs`（图例开关、版本标记）。导出/导入合并遵循原 iOS 规则：按 UUID 去重、保留 `modified` 较新记录、预览增/更/跳过数量后再确认写入。

### 6.2 离线寻路引擎（`routing_engine.js`）
- 加载 `routing.json`（含 `Atlas.bin` 叠加 `Corridors` + `RailRoutes` + `Junctions` + `Passenger` + `ExtraJunctions` 74 条通道 / 142 个接轨点），内置 29 条 160–200 km/h 客货共线白名单与 17 组历史更名站别名 `STATION_ALIASES`。
- `resolve()`：精确匹配 → 别名回退（如 `松江南→上海松江`、`新塘→广州新塘`、`丰台→北京丰台`），保留票面原站名并附带 `resolvedAlias` 提示。
- `legs()`：自动跨过连续未收录的中间小站衔接前后可定位站（如 `广州南 → 庆盛 → 虎门 → 深圳北` 输出 `bridgedOver: ["庆盛"]`），起终点未收录仍诚实报错。
- `preview()`：对未自动匹配的区间细分为 `recommended`（安全非绕行、符合类别的跨线推荐）、`review`（绕行或跨类别需核对）、`missing`（无站/无轨/跨海），支撑编辑器顶部「⚡ 一键应用推荐（N 段）」与单段「选用」。
- 完整实现 `checkpoints`、`linkedRuns`（含「经接轨点可达」）、`buildFootprints`、`buildHeatmap`、`buildTotals`（里程优先录入/存档值，缺失按轨道投影估算；排除未来日期与「暂不点亮」）。

### 6.3 离线时刻引擎（`timetable_engine.js`）
- 查询规范化：转大写、全角转半角、去除空白；支持单车次号（如 `K6`、`K842`、`G79`）与成对车次号（如 `K842/K843`），通过 `aliases` 分片展开匹配。
- 日期窗口：支持精确日期、月份、年份与「全部版本」；有日历的按日资料按始发日换算上车日；无当日匹配时单独显示邻近存档版本。
- 内置专项：`K841/K844 ⇄ K842/K843` 双向往返一键切换、`K831/K834` 2014 凯里候选、`Z170/Z167` 2025 vs 2026 双版同视角地图对比、`revisions.json` 40 条调图年表。
- 在线补停站：仅有目录的条目提供「从 RailLog 读取停站」，请求同源 `/api/raillog-stops?trainNumber=...&version=...`；验证响应后写入 `IndexedDB` 缓存；若无网络或未部署 Function，友好提示仍可手录。

### 6.4 按需离线识票引擎（`ocr_engine.js`）
- 首次打开识票界面时按需加载 `onnxruntime-web` 与 3 个 PP-OCRv4 模型（显示下载进度与取消按钮），初始化后缓存在 Cache Storage。
- 单图前端缩放至最长边 ≤ 960px → DBNet 文本检测 → 方向分类 → CRNN/CTC 中文识别（读取 `ppocr_keys_v1.txt`）。
- 完整移植 `TicketRecognition.swift` 解析器：老票字间空格合并、纯数字车次、电子票日期时刻防粘连、身份证号/订单号脱敏过滤、本机站表与时刻分片校验、疑似重复车票提醒。
- **隐私硬约束**：绝不把原图 Blob 或完整 OCR 原始文本写入 `IndexedDB` 或导出备份；用户逐张核对订正并点「保存」后仅入夹结构化车票字段。

### 6.5 Service Worker 与更新策略（`sw.js`）
- 缓存分层：
  1. `tj-shell-v1`（安装即预缓存）：HTML/CSS/JS、`manifest.webmanifest`、图标、WebP 素材、`meta.json`、`geom-0.bin`、`revisions.json`、`special.json`。
  2. `tj-map-v1`（按需缓存）：`geom-1.bin`、`geom-2.bin`、`routing.json`。
  3. `tj-timetable-v1`（按需或一键全量缓存）：`calendars.json` 与 `timetable/shards/*`。
  4. `tj-ocr-v1`（仅点击识票时缓存）：`data/ocr/*`。
- 更新机制：静态资源发布新版后修改 `sw.js` 内 `APP_VERSION`，手机打开时检测到新版 Service Worker 自动弹出轻量化底部提示「发现《铁道纪行》新版本 · 点击立即更新」，点击刷新即可完成热升级且不影响 `IndexedDB` 中已保存的车票。

---

## 7. 本地测试与 Cloudflare Pages 部署方案

1. **本地预览**：`tools/serve_local.py` 提供只读静态服务，默认绑定 `127.0.0.1` 空闲端口并输出可点击 `http://127.0.0.1:<port>/` 预览地址；支持 `--lan` 参数在家庭 Wi-Fi 下直接用 iPhone Safari 访问实测触控与「添加到主屏幕」。
2. **线上托管（Cloudflare Pages）**：
   - 推送本独立仓库或直接上传 `public/` + `functions/` 到 Cloudflare Pages（免费 HTTPS、自动 Brotli 压缩、无流量限制、单文件上限 25 MB，本项目最大单文件为 10.35 MB 的 `ch_PP-OCRv4_rec_infer.onnx`）。
   - 部署后打开 `https://<你的域名>.pages.dev`，在 iPhone Safari 点「分享 → 添加到主屏幕」即可得到名为「**铁道纪行**」、白底曜石黑反转图标的全屏离线应用。
   - **安全约束**：Pages Functions 仅白名单转发 `api.raillog.top`、`api.railgo.dev`、`crh.lihugang.top` 的 GET 接口，设置 8 秒超时与合理 `Cache-Control`，不记录任何请求者隐私，不设通用开放代理。

---

## 8. 分阶段实施与验证计划

### 阶段 1：数据编译、反转图标与核心 JS 引擎
- 实现 `tools/build_pwa_data.py`，生成白底黑银反转图标、WebP 素材、`meta.json`、`geom-0/1/2.bin`、`routing.json`、`timetable/` 全量分片与 `ocr/` 模型拷贝。
- 实现 `models.js`、`storage.js`、`routing_engine.js`、`timetable_engine.js`。
- 编写并运行 `node --test tests/core.test.mjs`，逐项验证：
  - K926（2023-05-04 衡阳/怀化全段连通）、K842/K843（15/15）、K831/K834（12/12）、K1295/K1298（13/13）、K34/K35（10/10）、Z170/Z167 双版差异
  - 防断线：`佛山  西` 空白清洗、`新塘`/`松江南`/`丰台` 别名回退、`广州南 → 庆盛 → 虎门 → 深圳北` 跨站桥接
  - 历史时刻：`K6`、`K842`、`G79` 查询与邻近存档、40 条调图年表
  - 数据兼容：Swift `Archive v1` 双向编解码（2001-01-01 纪元、二进制折线、`shapes` 池化）

### 阶段 2：1:1 iPhone/iPad 液态玻璃界面与离线壳层
- 实现 `app.css`、`map_renderer.js`、`app.js`、`sw.js` 与 `ui/*.js`（shell、wallet、editor、route_picker、train_finder、heatmap_stats、settings）。
- 通过本地预览服务 + 浏览器在 **iPhone 16 Pro 竖屏（393×852）** 与 **iPad 10 横屏（1180×820）** 双视口验证全部交互、动效、反色图标、车次查询带入保存、`K926` 一键应用推荐、热力图、备份导入导出与 `0` JS 报错。

### 阶段 3：按需离线拍照识票、Pages Functions 与上线指引
- 集成 `ocr_engine.js` 与 `ui/scanner.js`，使用合成车票 PNG 实测识别（`G79` 广州南→深圳北、日期时刻、老票字间空格、隐私脱敏、疑似重复提醒）及取消/断网降级。
- 编写 `functions/api/raillog-stops.js` 与 `functions/api/rolling-stock.js`（白名单转发 + 超时保护）。
- 编写 `README.md` 部署与 iPhone「添加到主屏幕」操作手册，完成全量回归与文件体积核查。

---

## 9. 验收标准

1. 新项目位于 `d:\Users\admin\Documents\铁道纪行\铁道纪行_PWA\`，原 iOS 工程与 Windows `1.1.0` 及本机真实 `journeys-v1.json` 零改动。
2. 桌面图标为清晰的白底曜石黑反转图标，名称为「铁道纪行」。
3. `tests/core.test.mjs` 全量通过，路由与防断线结果与 Windows `1.1.0` 一致。
4. iPhone 竖屏与 iPad 横屏 UI 完整复刻藏青玻璃视觉、双层蓝票、红金侧面列车、触控地图与全部核心操作，浏览器零控制台报错。
5. 断开网络刷新（开启 Service Worker 缓存后）仍可打开地图、查已缓存分片（或全量离线时刻库）、记录与查看车票、导出 `journeys-v1.json`。
6. 点击「拍照识票」按需加载 PP-OCRv4，成功识别合成车票且绝不写入原图与识别全文。
