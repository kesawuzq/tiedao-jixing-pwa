/**
 * TrainFinder sheet:
 * - Sharded lookup across 168,074 historical timetable runs (K6, K842, G79, etc.)
 * - Exact date / month / year / all-version window & nearby archive suggestions
 * - Quick shortcuts: 广州 ⇄ 贵阳 (K841-K844), 青岛北 → 广州白云 (Z170/Z167 2025 vs 2026), 40 Revisions
 * - Selectable boarding/alighting stops, route preview on map, online RailLog stop fetch, and "带入行程"
 */

import { RailTime, normalizeTrainCode, journeyRoutingKind } from "../models.js";
import { esc, svgIcon } from "./icons.js";
import { showToast } from "./shell.js";

export function openTrainFinderSheet(app, initialCode = "", onBringIn = null) {
  let code = initialCode || "";
  let prec = "全部";
  let dateStr = "";
  let results = null; // { matched, nearby, all }
  let selectedRec = null;
  let fromIdx = 0;
  let toIdx = 0;
  let loading = false;
  let errorMsg = "";

  const entry = app.sheets.push({
    title: "车次查询",
    tall: true,
    onClose: () => app.map.setPreview(null),
    html: `<div id="tf-root" style="display:flex;flex-direction:column;gap:12px"></div>`,
    onMount: ({ body }) => {
      const root = body.querySelector("#tf-root");

      const runSearch = async (queryCode = code) => {
        code = queryCode.trim();
        if (!code) {
          showToast("请输入车次号，如 K6、G79、K842");
          return;
        }
        loading = true;
        errorMsg = "";
        selectedRec = null;
        render();
        try {
          results = await app.timetable.searchWindow(code, { dateStr, precision: prec });
        } catch (err) {
          errorMsg = err.message || "查询失败";
          results = { matched: [], nearby: [], all: [] };
        } finally {
          loading = false;
          render();
        }
      };

      const openZ170Compare = async () => {
        try {
          const cmp = await app.timetable.z170Compare(app.routing);
          if (!cmp.versions.length) return;
          let activeIdx = 0;
          app.sheets.push({
            title: "Z170/Z167 经由对比",
            tall: true,
            onClose: () => app.map.setPreview(null),
            html: `<div id="z170-root" style="display:flex;flex-direction:column;gap:12px"></div>`,
            onMount: ({ body: zb }) => {
              const zr = zb.querySelector("#z170-root");
              const renderZ = () => {
                const v = cmp.versions[activeIdx];
                app.map.setPreview(v.polylines, v.label, "#7137E8", true);
                zr.innerHTML = `
                  <div class="seg-ctrl">
                    ${cmp.versions.map((x, i) => `<button type="button" class="${i === activeIdx ? "active" : ""}" data-zi="${i}">${esc(x.label)}</button>`).join("")}
                  </div>
                  <div class="card-group">
                    <div class="kv-row"><span class="k">车次</span><span class="v">${esc(v.number)}</span></div>
                    <div class="kv-row"><span class="k">时刻</span><span class="v">${v.departureText} 发 → ${v.arrivalText} 到（+${v.nights}天 · ${esc(v.duration)}）</span></div>
                    <div class="kv-row"><span class="k">里程</span><span class="v">${v.mileage ?? "—"} 公里 · ${v.stopCount} 站</span></div>
                    <div class="kv-row"><span class="k">走向</span><span class="v">${esc(v.routeName || v.lineNames)}</span></div>
                    <div class="kv-row"><span class="k">匹配</span><span class="v">${v.matchedLegs} / ${v.legCount} 段</span></div>
                  </div>
                  <div class="card-group flush">
                    ${v.stops.map((s, i) => `<div class="stop-row"><span class="seq">${i + 1}</span><span class="name">${esc(s.name)}</span><span class="tm">${i === 0 ? "始发" : s.arrivalText}</span><span class="tm">${i === v.stops.length - 1 ? "终到" : s.departureText}</span></div>`).join("")}
                  </div>
                `;
                zr.querySelectorAll("[data-zi]").forEach((b) => {
                  b.addEventListener("click", () => {
                    activeIdx = Number(b.dataset.zi);
                    renderZ();
                  });
                });
              };
              renderZ();
            },
          });
        } catch (err) {
          showToast(err.message || "加载对比失败");
        }
      };

      const openRevisions = async () => {
        const revs = await app.timetable.getRevisions();
        app.sheets.push({
          title: `调图年表（${revs.length} 条）`,
          tall: true,
          html: `<div class="card-group flush">
            ${revs
              .map(
                (r) => `<div class="list-row" style="flex-direction:column;align-items:flex-start;gap:4px">
                  <div class="title">${esc(r.title || r.label || r.name || "")}</div>
                  <div class="sub">${esc(RailTime.dateLabel(r.day))}${r.summary ? ` · ${esc(r.summary)}` : ""}</div>
                </div>`
              )
              .join("")}
          </div>`,
        });
      };

      const renderDetail = () => {
        const r = selectedRec;
        const stops = r.stops || [];
        const hasStops = stops.length >= 2;
        const subOk = hasStops && fromIdx < toIdx;
        const otherDir = (results?.all || []).find((x) => x.version === r.version && x.number !== r.number);

        root.innerHTML = `
          <div class="callout-row">
            <button type="button" class="btn-secondary sm" id="tf-back">← 返回列表</button>
            ${otherDir ? `<button type="button" class="btn-glass sm" id="tf-flip">${svgIcon("swap", 13)}<span>切换 ${esc(otherDir.number)}</span></button>` : ""}
          </div>
          <div class="card-group">
            <div class="kv-row"><span class="k">车次</span><span class="v"><strong>${esc(r.number)}</strong></span></div>
            <div class="kv-row"><span class="k">区间</span><span class="v">${esc(r.origin)} → ${esc(r.terminal)}</span></div>
            <div class="kv-row"><span class="k">版本</span><span class="v">${esc(r.tag)}</span></div>
            ${r.dated ? `<div class="kv-row"><span class="k">开行日</span><span class="v">${r.calendarCount} 天</span></div>` : ""}
          </div>
          ${
            hasStops
              ? `<div class="card-group">
                  <div class="form-grid">
                    <div class="field">
                      <label>上车站</label>
                      <select id="tf-from">${stops.slice(0, -1).map((s, i) => `<option value="${i}"${i === fromIdx ? " selected" : ""}>${i + 1}. ${esc(s.name)}（${s.departureText}发）</option>`).join("")}</select>
                    </div>
                    <div class="field">
                      <label>下车站</label>
                      <select id="tf-to">${stops.map((s, i) => (i > fromIdx ? `<option value="${i}"${i === toIdx ? " selected" : ""}>${i + 1}. ${esc(s.name)}（${s.arrivalText}到）</option>` : "")).join("")}</select>
                    </div>
                  </div>
                  <div class="callout-row">
                    <button type="button" class="btn-secondary sm" id="tf-preview"${subOk ? "" : " disabled"}>${svgIcon("map", 14)}<span>查看区间轨迹</span></button>
                    <button type="button" class="btn-primary sm" id="tf-bring" style="margin-left:auto"${subOk ? "" : " disabled"}>带入行程</button>
                  </div>
                  <div id="tf-preview-note" class="callout-sub"></div>
                </div>
                <div class="card-group flush">
                  ${stops
                    .map((s, i) => {
                      const cls = i === fromIdx || i === toIdx ? "edge in-range" : i > fromIdx && i < toIdx ? "in-range" : "";
                      return `<div class="stop-row ${cls}">
                        <span class="seq">${i + 1}</span>
                        <span class="name">${esc(s.name)}</span>
                        <span class="tm">${i === 0 ? "始发" : s.arrivalText}</span>
                        <span class="tm">${i === stops.length - 1 ? "终到" : s.departureText}</span>
                      </div>`;
                    })
                    .join("")}
                </div>`
              : `<div class="card-group">
                  <div class="callout-sub">该历史版本仅包含目录，暂未缓存沿途停站表。</div>
                  <div class="callout-row">
                    <button type="button" class="btn-secondary sm" id="tf-fetch-online">从 RailLog 读取停站</button>
                    <button type="button" class="btn-primary sm" id="tf-bring-basic">带入基本行程</button>
                  </div>
                </div>`
          }
        `;

        root.querySelector("#tf-back").addEventListener("click", () => {
          selectedRec = null;
          app.map.setPreview(null);
          render();
        });
        root.querySelector("#tf-flip")?.addEventListener("click", () => {
          selectedRec = otherDir;
          fromIdx = 0;
          toIdx = Math.max(0, (otherDir.stops?.length || 1) - 1);
          render();
        });
        root.querySelector("#tf-from")?.addEventListener("change", (e) => {
          fromIdx = Number(e.target.value);
          if (toIdx <= fromIdx) toIdx = Math.min(stops.length - 1, fromIdx + 1);
          render();
        });
        root.querySelector("#tf-to")?.addEventListener("change", (e) => {
          toIdx = Number(e.target.value);
          render();
        });
        root.querySelector("#tf-preview")?.addEventListener("click", () => {
          if (!app.routing) return;
          const prev = app.timetable.previewLeg(app.routing, r.number, r.version, stops, fromIdx, toIdx, r.dated);
          app.map.setPreview(prev.polylines, `${r.number}`, "#7137E8", true);
          root.querySelector("#tf-preview-note").textContent = `${prev.matchedLegs} / ${prev.totalLegs} 段已匹配 · ${prev.km} km${prev.lineNames ? ` · ${prev.lineNames}` : ""}`;
        });
        root.querySelector("#tf-bring")?.addEventListener("click", () => {
          const sub = stops.slice(fromIdx, toIdx + 1);
          const dep = sub[0].departure % 1440;
          const arr = sub[sub.length - 1].arrival % 1440;
          const dayOff = Math.floor(sub[sub.length - 1].arrival / 1440) - Math.floor(sub[0].departure / 1440);
          const tDay = RailTime.fromDayKey(r.originDays?.length ? r.originDays[0] : r.version);
          const picked = {
            train: r.number,
            kind: journeyRoutingKind({ train: r.number }),
            origin: { name: sub[0].name, pin: null },
            destination: { name: sub[sub.length - 1].name, pin: null },
            via: sub.slice(1, -1).map((s) => ({ name: s.name, pin: null })),
            travelDay: tDay,
            precision: "年月日",
            departure: dep,
            arrival: arr,
            arrivalDay: RailTime.addDays(Math.max(0, dayOff), tDay),
            scheduleStamp: r.dated ? null : r.version,
          };
          app.map.setPreview(null);
          app.sheets.pop();
          if (onBringIn) onBringIn(picked);
          else app.openEditor(picked, false);
        });
        root.querySelector("#tf-bring-basic")?.addEventListener("click", () => {
          const picked = {
            train: r.number,
            kind: journeyRoutingKind({ train: r.number }),
            origin: { name: r.origin, pin: null },
            destination: { name: r.terminal, pin: null },
            via: [],
            travelDay: RailTime.fromDayKey(r.version),
            precision: "年月日",
            scheduleStamp: r.dated ? null : r.version,
          };
          app.sheets.pop();
          if (onBringIn) onBringIn(picked);
          else app.openEditor(picked, false);
        });
        root.querySelector("#tf-fetch-online")?.addEventListener("click", async () => {
          try {
            showToast("正在从 RailLog 读取停站…");
            const fetched = await app.timetable.fetchRailLogStops(r.number, r.version, r.origin, r.terminal);
            r.stops = fetched;
            r.hasStops = fetched.length > 0;
            fromIdx = 0;
            toIdx = Math.max(0, fetched.length - 1);
            render();
          } catch (err) {
            showToast(err.message || "读取失败");
          }
        });
      };

      const render = () => {
        if (selectedRec) {
          renderDetail();
          return;
        }
        const matched = results?.matched || [];
        const nearby = results?.nearby || [];
        const itemHtml = (r, isNearby = false) => `<button type="button" class="list-row" data-rec-id="${esc(r.id)}" data-nearby="${isNearby ? "1" : "0"}">
          <div class="main">
            <div class="title">${esc(r.number)} · ${esc(r.origin)} → ${esc(r.terminal)}</div>
            <div class="sub">${esc(r.tag)}${r.hasStops ? ` · ${r.stops.length} 站` : " · 仅目录"}${isNearby && r.distanceDays != null ? ` · 相差 ${r.distanceDays} 天` : ""}</div>
          </div>
          ${svgIcon("chevronRight", 16)}
        </button>`;

        root.innerHTML = `
          <div class="card-group">
            <div class="field">
              <label>输入单车次或成对车次号（如 K6、G79、K842）</label>
              <div class="field-inline">
                <input id="tf-code" type="text" placeholder="如 K6 / K842 / K926" value="${esc(code)}" autocapitalize="characters" />
                <button type="button" class="btn-primary sm" id="tf-search">查询</button>
              </div>
            </div>
            <div class="seg-ctrl" id="tf-prec">
              ${["全部", "年月日", "年月", "年份"].map((p) => `<button type="button" class="${prec === p ? "active" : ""}" data-p="${p}">${p}</button>`).join("")}
            </div>
            ${
              prec !== "全部"
                ? `<div class="field"><input id="tf-date" type="${prec === "年月日" ? "date" : prec === "年月" ? "month" : "number"}" placeholder="${prec === "年份" ? "如 2023" : ""}" value="${esc(dateStr)}" /></div>`
                : ""
            }
            <div class="callout-row">
              <button type="button" class="btn-glass sm" id="tf-q-k842">广州 ⇄ 贵阳</button>
              <button type="button" class="btn-glass sm" id="tf-q-z170">Z170/Z167 对比</button>
              <button type="button" class="btn-glass sm" id="tf-q-revs">调图年表</button>
            </div>
          </div>
          ${
            loading
              ? `<div class="callout-sub" style="text-align:center;padding:18px">正在加载时刻分片…</div>`
              : errorMsg
                ? `<div class="callout-sub" style="color:var(--danger);padding:8px">${esc(errorMsg)}</div>`
                : results
                  ? `
                    ${
                      matched.length
                        ? `<div class="section-label"><span>匹配版本</span><span>${matched.length}</span></div>
                           <div class="card-group flush">${matched.slice(0, 60).map((r) => itemHtml(r, false)).join("")}</div>`
                        : `<div class="card-group"><div class="callout-sub">在所选时间范围内未找到 ${esc(normalizeTrainCode(code) || code)} 的存档版本。</div></div>`
                    }
                    ${
                      nearby.length
                        ? `<div class="section-label"><span>邻近存档（供参考）</span><span>${nearby.length}</span></div>
                           <div class="card-group flush">${nearby.map((r) => itemHtml(r, true)).join("")}</div>`
                        : ""
                    }
                  `
                  : `<div class="callout-sub" style="padding:8px 4px;line-height:1.6">内置 168,074 条历史时刻记录（2018–2026 年目录、2027 Q1 部分开行计划、K841–K844 往返及 2014 K831）。查哪个车次只加载对应的小分片，自动缓存可离线查询。</div>`
          }
        `;

        const cInp = root.querySelector("#tf-code");
        cInp.addEventListener("input", (e) => { code = e.target.value; });
        cInp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            runSearch(code);
          }
        });
        root.querySelector("#tf-search").addEventListener("click", () => runSearch(code));
        root.querySelectorAll("[data-p]").forEach((b) => {
          b.addEventListener("click", () => {
            prec = b.dataset.p;
            render();
            if (code.trim() && results) runSearch(code);
          });
        });
        root.querySelector("#tf-date")?.addEventListener("change", (e) => { dateStr = e.target.value; });
        root.querySelector("#tf-q-k842").addEventListener("click", () => {
          prec = "全部";
          dateStr = "";
          runSearch("K842");
        });
        root.querySelector("#tf-q-z170").addEventListener("click", openZ170Compare);
        root.querySelector("#tf-q-revs").addEventListener("click", openRevisions);

        root.querySelectorAll("[data-rec-id]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const pool = btn.dataset.nearby === "1" ? nearby : matched;
            const r = pool.find((x) => x.id === btn.dataset.recId);
            if (!r) return;
            selectedRec = r;
            fromIdx = 0;
            toIdx = Math.max(0, (r.stops?.length || 1) - 1);
            // Default Guangzhou <-> Guiyang slice for K841-K844
            if (r.stops?.length && (r.number.includes("K841") || r.number.includes("K842"))) {
              const iGz = r.stops.findIndex((s) => s.name === "广州");
              const iGy = r.stops.findIndex((s) => s.name === "贵阳");
              if (iGz >= 0 && iGy >= 0) {
                fromIdx = Math.min(iGz, iGy);
                toIdx = Math.max(iGz, iGy);
              }
            }
            render();
          });
        });
      };

      if (initialCode && initialCode.trim()) runSearch(initialCode);
      else render();
    },
  });
  return entry;
}
