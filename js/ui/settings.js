/**
 * Settings & Backup sheet for 《铁道纪行》 PWA:
 * - New identity header (铁道纪行 1.0.0 + inverted monochrome icon)
 * - Swift Archive v1 (journeys-v1.json) export & preview-merge import
 * - 30-day soft-delete recovery bin
 * - One-tap full offline timetable shard download (94 shards)
 * - Local storage quota / persistence status & open-source credits
 */

import { RailTime } from "../models.js";
import { getOcrCacheStatus } from "../ocr_engine.js";
import { esc, svgIcon } from "./icons.js";
import { showToast } from "./shell.js";

export async function openSettingsSheet(app) {
  const recovery = await app.store.listRecovery();
  const usage = await app.store.estimateUsage();
  const ttStatus = await app.timetable.getOfflineCacheStatus();
  const ocrStatus = await getOcrCacheStatus();
  const usageText = usage?.usage != null ? `${(usage.usage / 1024 / 1024).toFixed(1)} MB` : "—";

  const html = `
    <div class="card-group">
      <div class="app-identity">
        <img src="./icons/icon-192.png" alt="铁道纪行图标" />
        <div>
          <h4>铁道纪行</h4>
          <p>独立离线网页版 · 1.0.0（PWA 构建 1）</p>
          <p>底图快照：${esc(app.meta?.version || "—")} · 继承 1.1.0 全网联络线</p>
        </div>
      </div>
    </div>

    <div class="card-group">
      <div class="section-label"><span>本机车票与备份</span></div>
      <div class="kv-row"><span class="k">本机车票</span><span class="v">${app.items.length} 张</span></div>
      <div class="kv-row"><span class="k">可恢复</span><span class="v">${recovery.length} 张（30 天内）</span></div>
      <div class="kv-row"><span class="k">存储占用</span><span class="v">${usageText}${app.store.persisted ? " · 已开启防清理" : ""}</span></div>
      <div class="callout-row" style="margin-top:4px">
        <button type="button" class="btn-primary sm" id="st-export">${svgIcon("download", 15)}<span>导出车票备份</span></button>
        <label class="btn-secondary sm" style="cursor:pointer">
          ${svgIcon("upload", 15)}<span>导入并合并</span>
          <input type="file" accept=".json,application/json" id="st-import-file" hidden />
        </label>
      </div>
      <div class="callout-sub">完全兼容原 iOS 1.0（构建 9）与 Windows 1.1.0 的 <code>journeys-v1.json</code>。建议定期导出到「文件 → iCloud 云盘」。</div>
      ${
        recovery.length
          ? `<button type="button" class="btn-secondary sm" id="st-recovery" style="align-self:flex-start">查看可恢复的车票（${recovery.length}）</button>`
          : ""
      }
    </div>

    <div class="card-group">
      <div class="section-label"><span>历史时刻库离线缓存</span></div>
      <div class="kv-row"><span class="k">已缓存分片</span><span class="v" id="st-tt-stat">${ttStatus.cached} / ${ttStatus.total} 片</span></div>
      <div class="kv-row"><span class="k">全量大小</span><span class="v">约 ${(ttStatus.totalBytes / 1024 / 1024).toFixed(1)} MB（压缩传输更小）</span></div>
      <div id="st-tt-progress" class="hidden">
        <div class="progress-track"><div class="progress-fill" id="st-tt-bar" style="width:0%"></div></div>
        <div class="callout-sub" id="st-tt-msg" style="margin-top:4px">准备下载…</div>
      </div>
      <button type="button" class="btn-secondary sm" id="st-tt-download" style="align-self:flex-start" ${ttStatus.supported ? "" : "disabled"}>
        ${svgIcon("download", 14)}<span>${ttStatus.cached >= ttStatus.total ? "已全部离线可用" : "下载全量离线时刻库"}</span>
      </button>
      <div class="callout-sub">默认按需秒查并自动缓存单个车次分片；连 Wi-Fi 点一次上方按钮后，坐火车断网也能查全部 168,074 条历史时刻。</div>
    </div>

    <div class="card-group">
      <div class="section-label"><span>离线拍照识票模型</span></div>
      <div class="kv-row"><span class="k">PP-OCRv4</span><span class="v">${ocrStatus.cached >= 3 ? "已缓存 · 离线可用" : `已缓存 ${ocrStatus.cached} / ${ocrStatus.total}（约 15.4 MB，按需加载）`}</span></div>
      <div class="callout-sub">首次点击「车票夹 → 拍照识票」时自动下载并缓存在本机，原图绝不上传。</div>
    </div>

    <div class="card-group">
      <div class="section-label"><span>数据与致谢</span></div>
      <div class="callout-sub" style="line-height:1.55">
        铁路线网与站点数据 © OpenStreetMap contributors（ODbL 1.0）；海岸线、湖泊与地形来自 Natural Earth（公有领域）；车站与时刻参考 12306 公开信息、Chinese Railway GTFS（CC BY 4.0）、TrailSnap 与 RailLog。<br />
        所有个人车票仅保存在你当前设备浏览器本地 IndexedDB 中，绝不上传至任何服务器。
      </div>
    </div>
  `;

  app.sheets.push({
    title: "设置与备份",
    tall: true,
    html,
    onMount: ({ body }) => {
      body.querySelector("#st-export").addEventListener("click", async () => {
        const json = await app.store.exportArchiveJson();
        const day = RailTime.toYmd(RailTime.todayStart()).replace(/-/g, "");
        const blob = new Blob([json], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `铁道纪行_备份_${day}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast("已导出 journeys-v1 兼容备份");
      });

      body.querySelector("#st-import-file").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const prev = await app.store.previewImport(text);
          const ok = window.confirm(
            `备份共 ${prev.totalIncoming} 张车票：\n· 新增 ${prev.added} 张\n· 更新 ${prev.updated} 张\n· 跳过旧记录 ${prev.skipped} 张\n\n确认合并到本机车票夹（当前 ${prev.currentCount} 张）？`
          );
          if (!ok) return;
          const res = await app.store.applyImport(text);
          await app.reloadTickets();
          showToast(`合并完成：新增 ${res.added}，更新 ${res.updated}`);
          app.sheets.pop();
        } catch (err) {
          showToast(err.message || "备份文件读取失败");
        } finally {
          e.target.value = "";
        }
      });

      body.querySelector("#st-recovery")?.addEventListener("click", async () => {
        const list = await app.store.listRecovery();
        app.sheets.push({
          title: "可恢复的车票（30 天）",
          html: `<div class="card-group flush">
            ${list
              .map(
                (r) => `<div class="list-row">
                  <div class="main">
                    <div class="title">${esc(r.ticket.train || "未填")} · ${esc(r.ticket.origin.name)} → ${esc(r.ticket.destination.name)}</div>
                    <div class="sub">${esc(RailTime.label(r.ticket.travelDay, r.ticket.precision))} · 删除于 ${esc(RailTime.label(r.date, "年月日"))}</div>
                  </div>
                  <button type="button" class="btn-primary sm" data-rst-id="${esc(r.ticket.id)}">恢复</button>
                </div>`
              )
              .join("")}
          </div>`,
          onMount: ({ body: rb }) => {
            rb.querySelectorAll("[data-rst-id]").forEach((b) => {
              b.addEventListener("click", async () => {
                await app.store.restore(b.dataset.rstId);
                await app.reloadTickets();
                showToast("已恢复车票");
                app.sheets.clear();
              });
            });
          },
        });
      });

      const dlBtn = body.querySelector("#st-tt-download");
      dlBtn.addEventListener("click", async () => {
        const prog = body.querySelector("#st-tt-progress");
        const bar = body.querySelector("#st-tt-bar");
        const msg = body.querySelector("#st-tt-msg");
        const stat = body.querySelector("#st-tt-stat");
        dlBtn.disabled = true;
        prog.classList.remove("hidden");
        try {
          await app.timetable.downloadAllShards((done, total, cur) => {
            bar.style.width = `${Math.round((done / total) * 100)}%`;
            msg.textContent = `正在缓存 ${done} / ${total}：${cur}`;
          });
          stat.textContent = `${ttStatus.total} / ${ttStatus.total} 片`;
          dlBtn.textContent = "已全部离线可用";
          msg.textContent = "全部 168,074 条历史时刻已缓存至本机，断网可用！";
          showToast("全量离线时刻库已就绪");
        } catch (err) {
          msg.textContent = err.message || "下载中断";
          dlBtn.disabled = false;
        }
      });
    },
  });
}
