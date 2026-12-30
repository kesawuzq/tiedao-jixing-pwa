/**
 * Offline PP-OCRv4 Ticket Scanner UI sheet.
 * - Supports camera capture and multi-photo album selection (up to 12 photos)
 * - Lazy-loads WASM + PP-OCRv4 models on demand (~15.4 MB models)
 * - Shows live progress, privacy assurance, duplicate warnings, and review queue
 * - Never persists original photos or raw OCR text dumps
 */

import { RailTime } from "../models.js";
import { getOcrCacheStatus, recognizeTicketFile } from "../ocr_engine.js";
import { esc, svgIcon } from "./icons.js";
import { showToast } from "./shell.js";

export async function openScannerSheet(app) {
  const cacheInfo = await getOcrCacheStatus();
  const queue = []; // [{ name, result, error, saved }]
  let busy = false;
  let statusText = "";
  let statusPct = 0;

  app.sheets.push({
    title: "拍照识票",
    tall: true,
    html: `<div id="sc-root" style="display:flex;flex-direction:column;gap:12px"></div>`,
    onMount: ({ body }) => {
      const root = body.querySelector("#sc-root");

      const processFiles = async (fileList) => {
        const files = Array.from(fileList || []).slice(0, 12);
        if (!files.length || busy) return;
        busy = true;
        statusPct = 5;
        statusText = "准备识别…";
        render();

        for (let i = 0; i < files.length; i += 1) {
          const f = files[i];
          const item = { name: f.name || `车票 ${i + 1}`, result: null, error: null, saved: false };
          queue.push(item);
          try {
            const res = await recognizeTicketFile(
              f,
              app.routing,
              app.timetable,
              app.items,
              (msg, pct) => {
                statusText = files.length > 1 ? `[${i + 1}/${files.length}] ${msg}` : msg;
                statusPct = pct;
                updateProgress();
              }
            );
            item.result = res;
          } catch (err) {
            item.error = err.message || "识别失败";
          }
          render();
        }
        busy = false;
        statusText = `已完成 ${files.length} 张图片识别`;
        statusPct = 100;
        render();
      };

      const updateProgress = () => {
        const bar = root.querySelector("#sc-bar");
        const msg = root.querySelector("#sc-msg");
        if (bar) bar.style.width = `${statusPct}%`;
        if (msg) msg.textContent = statusText;
      };

      const render = () => {
        const cardsHtml = queue
          .map((q, idx) => {
            if (q.error) {
              return `<div class="card-group">
                <div class="callout-title" style="font-size:14.5px"><span class="txt">${esc(q.name)}</span></div>
                <div class="callout-sub" style="color:var(--danger)">${esc(q.error)}</div>
              </div>`;
            }
            if (!q.result) return "";
            const { ticket: t, dateFound, gaps, reference, duplicateWarning } = q.result;
            const canQuickSave = !q.saved && dateFound && t.origin?.name && t.destination?.name;
            return `<div class="card-group">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <strong style="font-size:15.5px;color:var(--navy)">${esc(t.train || "未识出车次")} · ${esc(t.origin?.name || "?")} → ${esc(t.destination?.name || "?")}</strong>
                ${q.saved ? `<span class="leg-badge">已入夹</span>` : ""}
              </div>
              <div class="callout-sub">
                ${dateFound ? esc(RailTime.label(t.travelDay, "年月日")) : "日期缺失"}
                ${t.departure != null ? ` · ${RailTime.clock(t.departure)} 发` : ""}
                ${t.seat ? ` · ${esc(t.seat)}` : ""}
                ${t.fare ? ` · ¥${esc(t.fare)}` : ""}
              </div>
              ${gaps?.length ? `<div class="hint-pills"><span class="hint-pill" style="background:#FFF9EF;color:var(--ochre)">待补全：${esc(gaps.join("、"))}</span></div>` : ""}
              ${reference ? `<div class="callout-sub">${esc(reference)}</div>` : ""}
              ${duplicateWarning ? `<div class="callout-sub" style="color:var(--ochre);font-weight:600">${esc(duplicateWarning)}</div>` : ""}
              <div class="callout-row">
                <button type="button" class="btn-secondary sm" data-sc-edit="${idx}">${svgIcon("edit", 13)}<span>核对并编辑</span></button>
                ${canQuickSave ? `<button type="button" class="btn-primary sm" data-sc-save="${idx}">直接收藏</button>` : ""}
              </div>
            </div>`;
          })
          .join("");

        root.innerHTML = `
          <div class="card-group">
            <div class="callout-sub" style="line-height:1.55">
              使用 <strong>PP-OCRv4</strong> 在你的设备本地离线识别，<strong>原图与身份证/订单号绝不上传或写入票夹</strong>。
              ${cacheInfo.cached >= 3 ? "（离线模型已缓存，断网可用）" : "（首次识票按需下载模型，之后离线秒开）"}
            </div>
            <div class="callout-row">
              <label class="btn-primary sm" style="cursor:pointer${busy ? ";opacity:0.5;pointer-events:none" : ""}">
                ${svgIcon("camera", 16)}<span>拍照识票</span>
                <input type="file" accept="image/*" capture="environment" id="sc-camera" hidden />
              </label>
              <label class="btn-secondary sm" style="cursor:pointer${busy ? ";opacity:0.5;pointer-events:none" : ""}">
                ${svgIcon("upload", 16)}<span>选照片（最多 12 张）</span>
                <input type="file" accept="image/*" multiple id="sc-album" hidden />
              </label>
            </div>
            ${
              busy || statusText
                ? `<div>
                    <div class="progress-track"><div class="progress-fill" id="sc-bar" style="width:${statusPct}%"></div></div>
                    <div class="callout-sub" id="sc-msg" style="margin-top:5px">${esc(statusText)}</div>
                  </div>`
                : ""
            }
          </div>
          ${cardsHtml}
        `;

        root.querySelector("#sc-camera")?.addEventListener("change", (e) => {
          processFiles(e.target.files);
          e.target.value = "";
        });
        root.querySelector("#sc-album")?.addEventListener("change", (e) => {
          processFiles(e.target.files);
          e.target.value = "";
        });
        root.querySelectorAll("[data-sc-edit]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const q = queue[Number(btn.dataset.scEdit)];
            if (q?.result?.ticket) {
              app.openEditor(q.result.ticket, false);
            }
          });
        });
        root.querySelectorAll("[data-sc-save]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const q = queue[Number(btn.dataset.scSave)];
            if (!q?.result?.ticket) return;
            const captured = app.routing ? app.routing.capture(q.result.ticket) : q.result.ticket;
            await app.saveTicket(captured);
            q.saved = true;
            showToast("已收藏识别车票");
            render();
          });
        });
      };

      render();
    },
  });
}
