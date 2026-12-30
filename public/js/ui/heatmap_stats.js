/**
 * Secondary sheets:
 * - HeatList (区间次数 & 定位)
 * - StatisticsScreen (足迹统计)
 * - Finder (搜索车站或线路 / 未开通)
 * - LineStations (沿线车站 / 接入车站)
 * - StationLines (经过某站的线路)
 */

import { RailTime, TRACK_LABELS } from "../models.js";
import { HEAT_COLORS } from "../routing_engine.js";
import { esc, lineKeyHtml, svgIcon } from "./icons.js";

export function openHeatListSheet(app, focusKeys = []) {
  const heat = app.routing.buildHeatmap(app.items);
  let q = "";
  const focusSet = new Set(focusKeys || []);

  app.sheets.push({
    title: "区间乘坐次数",
    tall: true,
    html: `<div id="hl-root" style="display:flex;flex-direction:column;gap:12px"></div>`,
    onMount: ({ body }) => {
      const root = body.querySelector("#hl-root");
      const render = () => {
        const list = heat.sections.filter((s) => {
          if (focusSet.size && !q && !focusSet.has(s.id)) return false;
          if (!q) return true;
          return s.title.includes(q) || s.line.includes(q);
        });
        root.innerHTML = `
          <div class="search-capsule">
            ${svgIcon("search", 16)}
            <input id="hl-q" type="search" placeholder="搜索车站或线路名" value="${esc(q)}" />
          </div>
          ${focusSet.size && !q ? `<button type="button" class="btn-secondary sm" id="hl-all" style="align-self:flex-start">显示全部 ${heat.sections.length} 段</button>` : ""}
          <div class="card-group flush">
            ${
              list.length
                ? list
                    .map((s) => {
                      const tickets = s.ids.map((id) => app.items.find((j) => j.id === id)).filter(Boolean);
                      const days = tickets.map((t) => t.travelDay).sort((a, b) => a - b);
                      const range = days.length ? `${RailTime.label(days[0], "年月日")} – ${RailTime.label(days[days.length - 1], "年月日")}` : "";
                      return `<div class="list-row" style="flex-direction:column;align-items:stretch;gap:6px">
                        <div style="display:flex;align-items:center;gap:8px">
                          <span class="heat-dot" style="background:${HEAT_COLORS[s.band]};width:14px;height:8px"></span>
                          <div class="main">
                            <div class="title">${esc(s.title)}</div>
                            <div class="sub">${esc(s.line)} · ${TRACK_LABELS[s.kind]} · ${esc(range)}</div>
                            <div class="sub">${esc(s.fromLabel)}→${esc(s.toLabel)} ${s.forward} 次 · 反向 ${s.reverse} 次${s.unknown ? ` · 未知 ${s.unknown} 次` : ""}</div>
                          </div>
                          <span class="badge">${s.count} 次</span>
                        </div>
                        <div class="callout-row">
                          <button type="button" class="btn-secondary sm" data-hl-loc="${esc(s.id)}">${svgIcon("pin", 13)}<span>定位</span></button>
                        </div>
                      </div>`;
                    })
                    .join("")
                : `<div class="callout-sub" style="padding:16px">还没有可统计的已乘区间。</div>`
            }
          </div>
        `;
        const inp = root.querySelector("#hl-q");
        inp.addEventListener("input", (e) => {
          q = e.target.value;
          const pos = e.target.selectionStart;
          render();
          const n = root.querySelector("#hl-q");
          if (n) { n.focus(); n.setSelectionRange(pos, pos); }
        });
        root.querySelector("#hl-all")?.addEventListener("click", () => {
          focusSet.clear();
          render();
        });
        root.querySelectorAll("[data-hl-loc]").forEach((b) => {
          b.addEventListener("click", () => {
            const seg = heat.sections.find((x) => x.id === b.dataset.hlLoc);
            if (seg) {
              app.sheets.clear();
              app.page = "history";
              app.heatEnabled = true;
              app.map.tab = "history";
              app.map.heatMode = true;
              app.map.heatmap = heat;
              app.map.fitBoundsAnimated(seg.bounds, 70);
              app.refreshAll();
            }
          });
        });
      };
      render();
    },
  });
}

export function openStatsSheet(app) {
  const t = app.routing.buildTotals(app.items);
  const html = `
    <div class="kpi-grid">
      <div class="kpi-card"><div class="num">${t.count}</div><div class="lbl">已完成行程</div></div>
      <div class="kpi-card"><div class="num">${t.stations}</div><div class="lbl">到访车站</div></div>
      <div class="kpi-card"><div class="num">${t.totalKm.toLocaleString()}</div><div class="lbl">累计里程（km）</div></div>
      <div class="kpi-card"><div class="num">${t.uniqueKm.toLocaleString()}</div><div class="lbl">去重足迹（km）</div></div>
    </div>
    ${t.estimated || t.partial ? `<div class="callout-sub" style="padding:0 4px">含 ${t.estimated} 程按轨道估算里程${t.partial ? `、${t.partial} 程存在未匹配区段` : ""}（未来车票不计入统计）。</div>` : ""}
    ${
      t.lines.length
        ? `<div class="section-label"><span>线路完成度</span><span>${t.lines.length} 条</span></div>
           <div class="card-group flush">
             ${t.lines
               .slice(0, 40)
               .map(
                 (l) => `<div class="list-row" style="flex-direction:column;align-items:stretch;gap:5px">
                   <div style="display:flex;justify-content:space-between;gap:8px;font-size:14px">
                     <strong>${esc(l.name)}</strong>
                     <span style="color:var(--subtle);font-size:12.5px">${l.km} km · ${l.rides} 程${l.completion != null ? ` · ${(l.completion * 100).toFixed(0)}%` : ""}</span>
                   </div>
                   ${l.completion != null ? `<div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, l.completion * 100)}%"></div></div>` : ""}
                 </div>`
               )
               .join("")}
           </div>`
        : `<div class="card-group"><div class="callout-sub">记录行程后即可生成线路与车型统计。</div></div>`
    }
    ${
      t.stock.length
        ? `<div class="section-label"><span>车型记录</span><span>${t.stock.length} 种</span></div>
           <div class="card-group flush">
             ${t.stock.map((s) => `<div class="list-row"><div class="main"><div class="title">${esc(s.model)}</div></div><span class="badge">${s.count} 程</span></div>`).join("")}
           </div>`
        : ""
    }
  `;
  app.sheets.push({ title: "足迹统计", tall: true, html });
}

export function openFinderSheet(app) {
  let tab = "all"; // all | future
  let q = "";

  app.sheets.push({
    title: "搜索车站或线路",
    tall: true,
    html: `<div id="fd-root" style="display:flex;flex-direction:column;gap:12px"></div>`,
    onMount: ({ body }) => {
      const root = body.querySelector("#fd-root");
      const render = () => {
        const stations = tab === "all" && q.trim() ? app.routing.searchStations(q, 20) : [];
        const lines = tab === "future" ? app.routing.searchLines("未开通").filter((l) => !q.trim() || app.routing.featureMatches(l, q)) : app.routing.searchLines(q);

        root.innerHTML = `
          <div class="search-capsule">
            ${svgIcon("search", 16)}
            <input id="fd-q" type="search" placeholder="输入站名或线路（如 广九线、新塘、未开通）" value="${esc(q)}" />
          </div>
          <div class="seg-ctrl">
            <button type="button" class="${tab === "all" ? "active" : ""}" data-ft="all">车站与线路</button>
            <button type="button" class="${tab === "future" ? "active" : ""}" data-ft="future">未开通</button>
          </div>
          ${
            stations.length
              ? `<div class="section-label"><span>车站</span><span>${stations.length}</span></div>
                 <div class="card-group flush">
                   ${stations
                     .map(
                       (s) => `<button type="button" class="list-row" data-st-id="${s.id}">
                         <div class="main">
                           <div class="title">${esc(s.title)}</div>
                           <div class="sub">${esc((s.lines || []).slice(0, 3).join(" / ") || "客运站")}</div>
                         </div>
                         ${svgIcon("chevronRight", 16)}
                       </button>`
                     )
                     .join("")}
                 </div>`
              : ""
          }
          <div class="section-label"><span>${tab === "future" ? "未开通线路" : "线路"}</span><span>${lines.length}</span></div>
          <div class="card-group flush">
            ${
              lines.length
                ? lines
                    .map(
                      (l) => `<button type="button" class="list-row" data-ln-id="${l.id}">
                        ${lineKeyHtml(l.isUnopened, l.layer === 1 ? "#DF202D" : l.layer === 2 ? "#355BC5" : "#474D57")}
                        <div class="main">
                          <div class="title">${esc(l.title)}</div>
                          <div class="sub">${l.isUnopened ? "未开通" : l.stopCount ? `已核对 ${l.stopCount} 站` : "无客运站表"}</div>
                        </div>
                        ${svgIcon("chevronRight", 16)}
                      </button>`
                    )
                    .join("")
                : `<div class="callout-sub" style="padding:14px">未找到匹配项。</div>`
            }
          </div>
        `;

        const inp = root.querySelector("#fd-q");
        inp.addEventListener("input", (e) => {
          q = e.target.value;
          const pos = e.target.selectionStart;
          render();
          const n = root.querySelector("#fd-q");
          if (n) { n.focus(); n.setSelectionRange(pos, pos); }
        });
        root.querySelectorAll("[data-ft]").forEach((b) => {
          b.addEventListener("click", () => { tab = b.dataset.ft; render(); });
        });
        root.querySelectorAll("[data-st-id]").forEach((b) => {
          b.addEventListener("click", () => {
            const st = app.meta.stations.find((x) => x.id === Number(b.dataset.stId));
            if (st) {
              app.sheets.clear();
              app.focusStation(st);
            }
          });
        });
        root.querySelectorAll("[data-ln-id]").forEach((b) => {
          b.addEventListener("click", () => {
            app.sheets.clear();
            app.focusLineById(Number(b.dataset.lnId));
          });
        });
      };
      render();
      setTimeout(() => root.querySelector("#fd-q")?.focus(), 80);
    },
  });
}

export function openLineStationsSheet(app, lineId) {
  const detail = app.routing.getLineDetail(lineId);
  if (!detail) return;
  const html = (detail.sections || [])
    .map(
      (sec) => `<div class="section-label"><span>${esc(sec.name)}</span><span>${sec.stations.length} 站</span></div>
        <div class="card-group flush">
          ${sec.stations
            .map(
              (s, i) => `<button type="button" class="list-row" data-ls-sid="${s.id}">
                <span style="width:24px;color:var(--subtle);font-size:12px">${i + 1}</span>
                <div class="main">
                  <div class="title">${esc(s.name)}${s.isPlanned ? " · 未开通" : ""}</div>
                </div>
                ${svgIcon("pin", 15)}
              </button>`
            )
            .join("")}
        </div>`
    )
    .join("");
  app.sheets.push({
    title: detail.title,
    tall: true,
    html: html || `<div class="callout-sub">暂无已核对的车站列表。</div>`,
    onMount: ({ body }) => {
      body.querySelectorAll("[data-ls-sid]").forEach((b) => {
        b.addEventListener("click", () => {
          const sid = Number(b.dataset.lsSid);
          app.sheets.clear();
          app.focusLineById(lineId, sid);
        });
      });
    },
  });
}

export function openStationLinesSheet(app, station) {
  const lines = (station.lines || []).map((lid) => app.meta.lines.find((l) => l.id === lid)).filter(Boolean);
  app.sheets.push({
    title: `${station.name} · 经过线路`,
    html: `<div class="card-group flush">
      ${lines
        .map(
          (l) => `<button type="button" class="list-row" data-sl-lid="${l.id}">
            ${lineKeyHtml(l.isUnopened, l.layer === 1 ? "#DF202D" : l.layer === 2 ? "#355BC5" : "#474D57")}
            <div class="main"><div class="title">${esc(l.title)}</div></div>
            ${svgIcon("chevronRight", 16)}
          </button>`
        )
        .join("")}
    </div>`,
    onMount: ({ body }) => {
      body.querySelectorAll("[data-sl-lid]").forEach((b) => {
        b.addEventListener("click", () => {
          app.sheets.clear();
          app.focusLineById(Number(b.dataset.slLid), station.id);
        });
      });
    },
  });
}
