# 《铁道纪行》离线网页应用（PWA）

独立全新的私人铁路旅行记录网页应用（**`1.0.0` · PWA 构建 1**），与原《阿文的铁道大纪行》iOS 1.0（构建 9）及 Windows `1.1.0` 完全分离，采用**纯白底 + 曜石黑金属光泽**反转新图标，**摆脱 Mac 与 7 天免费签名限制**，在 iPhone Safari「添加到主屏幕」后即可作为全屏离线 App 永久使用。

## 核心特性

- **1:1 复刻原 iOS 液态玻璃界面**：iPhone 竖屏（顶部动漫车头 / 紫色足迹标 / 双层蓝票动效 + 底部四标签胶囊与圆形 `+` 按钮）；iPad 横屏（自动切换左侧圆角玻璃车票夹/私铁索引 + 右侧全国地图）。
- **60fps 多点触控地图**：双指捏合缩放、单指惯性拖拽、双击放大、国铁/私铁线网图、粤港澳与深铁城际未开通虚线、统一亮蓝紫 `#7137E8` 足迹与五档热力图。
- **完整继承 Windows `1.1.0` 寻路与防断线引擎**：内置全国 **74 条联络线通道 / 142 个接轨点 / 29 条客货共线快铁白名单**、站名内部空格清理、17 组历史更名站别名回退、未收录中间站跨站桥接及「⚡ 一键应用推荐」。
- **168,074 条历史时刻库按需分片**：查 `K6`、`K842`、`G79` 等只秒拉对应小分片（共 94 片）并自动缓存；含 `K841–K844` 往返切换、`Z170/Z167` 双版对比与 40 条调图年表；设置页可**一键下载全量离线时刻库**。
- **按需离线拍照识票（PP-OCRv4）**：基于 `onnxruntime-web` 单线程 WASM，在手机本地离线识别相机拍照或相册多选（最多 12 张）；**模型与 WASM 仅在首次点击「拍照识票」时按需下载并缓存，原图与身份证/订单号绝不上传或写入票夹**。
- **可选联网代理（Cloudflare Pages Functions）**：内置白名单代理 [raillog-stops.js](functions/api/raillog-stops.js) 与 [rolling-stock.js](functions/api/rolling-stock.js)，解决浏览器 CORS，保留历史停站补抓与动车组/车型查询。
- **数据完全互通**：本地 `IndexedDB` 存储（开启防清理持久化 + 30 天误删恢复），**100% 兼容原 iOS 1.0(9) 与 Windows `1.1.0` 的 `journeys-v1.json`** 备份导入导出。

## 本地预览与手机 Wi-Fi 体验

```powershell
# 仅本机预览
py -3 tools/serve_local.py --port 18940

# 允许同一 Wi-Fi 下的 iPhone Safari 访问实测
py -3 tools/serve_local.py --port 18940 --lan
```

> 注：iPhone Safari 的「添加到主屏幕」完整离线 Service Worker 能力需要 **HTTPS**，局域网 HTTP 仅适合临时预览，正式使用请按下方步骤免费部署到 Cloudflare Pages。

## 线上地址与更新方式（GitHub Pages · 永久免费 HTTPS）

- **正式访问地址**：`https://kesawuzq.github.io/tiedao-jixing-pwa/`
- **GitHub 仓库**：`https://github.com/kesawuzq/tiedao-jixing-pwa`（纯代码与公开路网/时刻资源，**不含任何个人车票数据**）
- **以后在 Windows 上改完代码一键更新上线**：
  ```powershell
  # 先提交修改到 main，然后执行：
  powershell -ExecutionPolicy Bypass -File .\tools\publish_gh_pages.ps1
  ```
- *说明*：GitHub Pages 纯静态托管支持全部核心功能（国铁/私铁地图、74 条全国联络线、4 项防断线、168,074 条历史时刻、离线 PP-OCRv4 拍照识票、车票导入导出）；仅两个可选跨域联网小功能（RailLog 补抓缺失停站、联网查动车组车型）需搭配下方可选的 Cloudflare Pages 才启用。

## 备选部署：Cloudflare Pages（如需启用联网查车型代理）

本项目最大单文件为 `14.16 MB`（`ort-wasm-simd-threaded.wasm`），全部 121 个文件均远小于 Cloudflare Pages `25 MB` 单文件上限，可直接免费托管。

### 方式 A：GitHub 关联部署（推荐，以后 Windows 改完代码推送即自动更新）
1. 在 GitHub 新建一个私有或公开仓库，把本目录（`铁道纪行_PWA/`）的内容推送上去（`.gitignore` 已自动排除 `node_modules/`）。
2. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → Create → Pages → Connect to Git**，选择该仓库。
3. 构建设置如下（零构建命令，直接部署纯静态目录 + Pages Functions）：
   - **Framework preset**：`None`
   - **Build command**：留空
   - **Build output directory**：`public`
4. 点击 **Save and Deploy**，约 1 分钟后即可获得 `https://<项目名>.pages.dev` 专属 HTTPS 地址。

### 方式 B：命令行一键直传（无需 GitHub）
```powershell
npx wrangler pages deploy public --project-name=tiedao-jixing
```
（使用方式 B 若同时启用 `/api/raillog-stops` 和 `/api/rolling-stock`，请在仓库根目录执行并确认 `functions/` 一并上传。）

## iPhone / iPad「添加到主屏幕」步骤

1. 用 **iPhone Safari** 打开你的 Cloudflare Pages `https://...pages.dev` 地址。
2. 点底部工具栏「**分享**」按钮 → 选择「**添加到主屏幕**」→ 确认名称为「**铁道纪行**」→ 点「**添加**」。
3. 从桌面新图标（纯白底曜石黑反转车头）打开，即为无地址栏全屏 App。
4. 首次连 Wi-Fi 时建议进 **「⋯ 设置与备份」** 点一次 **「下载全量离线时刻库」**，之后坐火车断网也能查全部历史车次；第一次点 **「拍照识票」** 后，离线识票模型也会自动缓存在本机。

## 导入旧手机 / Windows 车票记录

1. 在原 iPhone `1.0（构建 9）` 或 Windows `1.1.0` 中打开 **「设置与备份 → 导出车票备份」**，得到 `journeys-v1.json`（建议存入 iCloud 云盘）。
2. 在《铁道纪行》PWA 打开 **「设置与备份 → 导入并合并」**，选择该 JSON 文件，确认预览张数后即可无损合并（按 UUID 去重、保留较新修改，手选线路与「暂不点亮」完整保留）。

## 测试与数据重建

```powershell
# 运行全部 Node 核心单元与解析测试
npm test

# 若源底图或 ExtraJunctions 更新，重新只读编译全部静态资源
py -3 tools/build_pwa_data.py
```
