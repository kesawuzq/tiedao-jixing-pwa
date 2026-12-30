/**
 * App shell UI: Sheet stack manager, Toasts, Top MapTools, MapCallout,
 * Bottom Tab Bar, and Guangdong/Shenzhen private rail index.
 */

import { RailTime, TRACK_DISPLAY_ORDER, TRACK_LABELS, stationKey } from "../models.js";
import { HEAT_BANDS, HEAT_COLORS } from "../routing_engine.js";
import { esc, lineKeyHtml, mastheadHtml, scenicRailBannerHtml, svgIcon, trackMarkHtml } from "./icons.js";

export function showToast(msg, duration = 2400) {
  const host = document.getElementById("toast-host");
  if (!host) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s ease";
    setTimeout(() => el.remove(), 260);
  }, duration);
}

export class SheetManager {
  constructor(host, onEmpty = null) {
    this.host = host;
    this.stack = [];
    this.onEmpty = onEmpty;
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.stack.length) {
        this.pop();
      }
    });
  }

  push({ title, html, tall = false, leftBtn = null, rightBtn = null, onMount = null, onClose = null }) {
    const layer = document.createElement("div");
    layer.className = "sheet-layer";
    const backdrop = document.createElement("div");
    backdrop.className = "sheet-backdrop";
    backdrop.addEventListener("click", () => this.pop());

    const panel = document.createElement("div");
    panel.className = `sheet-panel${tall ? " tall" : ""}`;
    panel.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <div class="hdr-left">${leftBtn ? `<button class="link-btn" data-role="left">${esc(leftBtn.label)}</button>` : `<button class="link-btn" data-role="close">关闭</button>`}</div>
        <h3>${esc(title)}</h3>
        <div class="hdr-right">${rightBtn ? `<button class="link-btn" data-role="right">${esc(rightBtn.label)}</button>` : `<span style="width:44px;display:inline-block"></span>`}</div>
      </div>
      <div class="sheet-body">${html}</div>
    `;
    layer.appendChild(backdrop);
    layer.appendChild(panel);
    this.host.appendChild(layer);

    const entry = { layer, panel, body: panel.querySelector(".sheet-body"), onClose };
    this.stack.push(entry);

    const closeBtn = panel.querySelector('[data-role="close"]');
    if (closeBtn) closeBtn.addEventListener("click", () => this.pop());
    const lBtn = panel.querySelector('[data-role="left"]');
    if (lBtn && leftBtn?.onClick) lBtn.addEventListener("click", () => leftBtn.onClick(entry));
    const rBtn = panel.querySelector('[data-role="right"]');
    if (rBtn && rightBtn?.onClick) rBtn.addEventListener("click", () => rightBtn.onClick(entry));

    if (onMount) onMount(entry);
    return entry;
  }

  pop() {
    const entry = this.stack.pop();
    if (!entry) return;
    entry.layer.remove();
    if (entry.onClose) entry.onClose();
    if (!this.stack.length && this.onEmpty) this.onEmpty();
  }

  clear() {
    while (this.stack.length) {
      const entry = this.stack.pop();
      entry.layer.remove();
      if (entry.onClose) entry.onClose();
    }
    if (this.onEmpty) this.onEmpty();
  }
}

export function renderBottomBar(container, app) {
  const tabs = [
    { id: "map", label: "国铁线网图", icon: "map" },
    { id: "guangdong", label: "私铁线网图", icon: "train" },
    { id: "history", label: "我的足迹", icon: "footprints" },
    { id: "wallet", label: "车票夹", icon: "ticket" },
  ];
  container.innerHTML = `
    <div class="tab-capsule glass">
      ${tabs
        .map(
          (t) => `<button class="tab-btn${app.page === t.id ? " active" : ""}" data-tab="${t.id}" aria-label="${t.label}">
            ${svgIcon(t.icon, 21, app.page === t.id ? 2.2 : 1.8)}
            <span class="lbl">${t.label.replace("线网图", "线网")}</span>
          </button>`
        )
        .join("")}
    </div>
    <button class="fab-add" id="btn-fab-add" aria-label="新增行程">${svgIcon("plus", 28, 2.2)}</button>
  `;
  container.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => app.openPage(btn.dataset.tab));
  });
  container.querySelector("#btn-fab-add").addEventListener("click", () => app.openEditor());
}

export function renderMapTools(container, app) {
  const wide = app.isWide;
  const regional = app.page === "guangdong";

  const legendItems = regional
    ? `<span class="legend-item">${lineKeyHtml(false, "#1D4383")}已开通</span>`
    : TRACK_DISPLAY_ORDER.map((k) => {
        const on = app.tracks.has(k);
        return `<button class="legend-item${on ? "" : " off"}" data-track="${k}">${trackMarkHtml(k)}${TRACK_LABELS[k]}</button>`;
      }).join("");

  const showRidden = regional || (app.items.length > 0 && !app.heatEnabled);
  const legendHtml = `<div class="legend-bar glass">
    ${legendItems}
    <span class="legend-sep"></span>
    <button class="legend-item${app.showFuture ? "" : " off"}" id="btn-toggle-future">${lineKeyHtml(true, regional ? "#365DAE" : "#474D57")}未开通</button>
    ${showRidden ? `<span class="legend-sep"></span><span class="legend-item"><span class="ridden-swatch"></span>已乘</span>` : ""}
  </div>`;

  const topHtml = wide
    ? `<div class="top-row">
         <button class="wide-search-btn glass-pill" id="btn-open-finder">${svgIcon("search", 18, 2.1)}<span>搜索车站或线路</span></button>
         <div class="top-actions">${legendHtml}</div>
       </div>`
    : `<div class="top-row">
         ${mastheadHtml(app.page)}
         <div class="top-actions">
           <button class="glass-circle" id="btn-open-finder" aria-label="搜索车站或线路">${svgIcon("search", 19, 2.1)}</button>
           <button class="glass-circle" id="btn-open-settings" aria-label="设置与备份">${svgIcon("ellipsis", 19, 2.1)}</button>
         </div>
       </div>
       ${legendHtml}`;

  const bottomCardHtml = renderCalloutOrSummary(app);

  container.innerHTML = `
    ${topHtml}
    <div class="tools-spacer"></div>
    <div class="map-mid-bottom">
      <button class="osm-credit" id="btn-osm-settings">© OpenStreetMap · ODbL</button>
      <div class="map-controls">
        <div class="zoom-capsule glass">
          <button id="btn-zoom-in" aria-label="放大">${svgIcon("plus", 19, 2.1)}</button>
          <div class="z-sep"></div>
          <button id="btn-zoom-out" aria-label="缩小">${svgIcon("minus", 19, 2.1)}</button>
        </div>
        <button class="overview-btn glass" id="btn-overview" aria-label="查看全貌">
          ${svgIcon("viewfinder", 18, 1.9)}
          <span>${regional ? "全网" : "全国"}</span>
        </button>
      </div>
    </div>
    ${bottomCardHtml}
  `;

  container.querySelector("#btn-open-finder")?.addEventListener("click", () => app.openFinder());
  container.querySelector("#btn-open-settings")?.addEventListener("click", () => app.openSettings());
  container.querySelector("#btn-osm-settings")?.addEventListener("click", () => app.openSettings());
  container.querySelector("#btn-zoom-in")?.addEventListener("click", () => app.map.zoomByAnimated(1.65));
  container.querySelector("#btn-zoom-out")?.addEventListener("click", () => app.map.zoomByAnimated(1 / 1.65));
  container.querySelector("#btn-overview")?.addEventListener("click", () => {
    app.focus = null;
    app.map.focus = null;
    app.map.setPreview(null);
    app.map.home(true);
    app.refreshTools();
  });
  container.querySelector("#btn-toggle-future")?.addEventListener("click", () => {
    app.showFuture = !app.showFuture;
    app.map.showFuture = app.showFuture;
    app.map.requestRender(false);
    app.refreshTools();
  });
  container.querySelectorAll("[data-track]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = Number(btn.dataset.track);
      if (app.tracks.has(k)) app.tracks.delete(k);
      else app.tracks.add(k);
      app.map.tracks = new Set(app.tracks);
      app.map.requestRender(false);
      app.refreshTools();
    });
  });

  wireCalloutActions(container, app);
}

function renderCalloutOrSummary(app) {
  const f = app.focus;
  if (f) {
    if (f.type === "station") {
      const st = f.station;
      return `<div class="callout-card glass-panel">
        <div class="callout-title">
          <span class="ico">${svgIcon("pin", 19)}</span>
          <span class="txt">${esc(st.title || st.name)}</span>
          <button class="callout-close" data-act="clear-focus" aria-label="关闭">${svgIcon("x", 15, 2.3)}</button>
        </div>
        ${
          st.isPlanned
            ? `<div class="callout-row">${(st.lines || []).map((lid) => {
                const line = app.meta.lines.find((l) => l.id === lid);
                return line ? `<button class="btn-secondary sm" data-act="focus-line" data-lid="${lid}">${esc(line.title)}</button>` : "";
              }).join("")}</div>`
            : `<div class="callout-row">
                <button class="btn-primary sm" data-act="from-station">从这里出发</button>
                <button class="btn-secondary sm" data-act="to-station">到达这里</button>
                ${(st.lines || []).length ? `<button class="btn-secondary sm" data-act="station-lines">经过线路 (${st.lines.length})</button>` : ""}
              </div>`
        }
      </div>`;
    }
    if (f.type === "line") {
      const detail = f.detail;
      const title = app.page === "guangdong" ? detail.gdName || detail.title : detail.title;
      const countText = detail.isUnopened
        ? "未开通"
        : detail.accessOnly
          ? `可接入 ${detail.stopIds.length} 站`
          : detail.stopIds.length
            ? `已核对 ${detail.stopIds.length} 站`
            : "暂无可核实的客运站";
      return `<div class="callout-card glass-panel">
        <div class="callout-title">
          <span class="ico">${svgIcon("route", 19)}</span>
          <span class="txt">${esc(title)}</span>
          <button class="callout-close" data-act="clear-focus" aria-label="关闭">${svgIcon("x", 15, 2.3)}</button>
        </div>
        <div class="callout-row">
          ${lineKeyHtml(detail.isUnopened, app.page === "guangdong" ? "#1D4383" : detail.layer === 1 ? "#DF202D" : detail.layer === 2 ? "#355BC5" : "#474D57")}
          <span class="callout-sub" style="flex:1">${esc(countText)}${detail.subname ? ` · ${esc(detail.subname)}` : ""}</span>
          ${detail.stopIds.length ? `<button class="btn-secondary sm" data-act="line-stations" data-lid="${detail.id}">${detail.accessOnly ? "接入车站" : "沿线车站"}</button>` : ""}
        </div>
      </div>`;
    }
    if (f.type === "airportLink") {
      return `<div class="callout-card glass-panel">
        <div class="callout-title">
          <span class="ico">${svgIcon("train", 19)}</span>
          <span class="txt">穗深城际 · 深圳机场至皇岗口岸</span>
          <button class="callout-close" data-act="clear-focus" aria-label="关闭">${svgIcon("x", 15, 2.3)}</button>
        </div>
        <div class="callout-row">
          ${lineKeyHtml(true, "#365DAE")} <span class="callout-sub">未开通</span>
          ${(app.meta.airportLineIDs || []).map((lid) => {
            const l = app.meta.lines.find((x) => x.id === lid);
            return l ? `<button class="btn-secondary sm" data-act="focus-line" data-lid="${lid}">${l.shenzhenExtension && l.name.includes("机前") ? "机前段" : "前皇段"}</button>` : "";
          }).join("")}
        </div>
        <div class="callout-sub">深圳机场 → 西乡 → 宝安 → 前海 → 超级总部 → 皇岗口岸</div>
      </div>`;
    }
    if (f.type === "trip") {
      const t = f.trip;
      const preview = app.routing ? app.routing.previewJourney(t) : null;
      const status = t.travelDay > RailTime.todayStart()
        ? "尚未出发"
        : preview && preview.matchedLegs > 0
          ? `${preview.matchedLegs} / ${preview.totalLegs} 段已点亮`
          : "未匹配区间，已保留车票";
      return `<div class="callout-card glass-panel">
        <div class="callout-title">
          <span class="ico">${svgIcon("ticket", 19)}</span>
          <span class="txt">${esc(t.origin.name)} → ${esc(t.destination.name)}</span>
          <button class="callout-close" data-act="clear-focus" aria-label="关闭">${svgIcon("x", 15, 2.3)}</button>
        </div>
        <div class="callout-row">
          <div style="flex:1;min-width:0">
            <div class="callout-sub" style="color:var(--ink);font-weight:600">${esc(RailTime.label(t.travelDay, t.precision))} · ${esc(t.train || "未填车次")}</div>
            <div class="callout-sub">${esc(status)}</div>
          </div>
          <button class="btn-secondary sm" data-act="open-detail" data-tid="${esc(t.id)}">查看车票</button>
        </div>
      </div>`;
    }
    if (f.type === "history") {
      const today = RailTime.todayStart();
      const traveled = app.items.filter((j) => RailTime.startOfDay(j.travelDay) <= today);
      if (!traveled.length) {
        return `<div class="callout-card glass-panel">
          <div class="callout-title">
            <span class="ico">${svgIcon("map", 19)}</span>
            <span class="txt">还没有旅行足迹</span>
            <button class="callout-close" data-act="clear-focus" aria-label="关闭">${svgIcon("x", 15, 2.3)}</button>
          </div>
          <div class="callout-row">
            <button class="btn-primary sm" data-act="add-trip">记录第一程</button>
          </div>
        </div>`;
      }
      const stCount = new Set(traveled.flatMap((j) => [j.origin, ...(j.via || []), j.destination]).map((s) => stationKey(s.name))).size;
      const heatScale = app.heatEnabled
        ? `<div class="heat-scale">${HEAT_BANDS.map((b, i) => `<span class="heat-band"><span class="heat-dot" style="background:${HEAT_COLORS[i]}"></span>${b}</span>`).join("")}<span>次</span></div>`
        : "";
      return `<div class="callout-card glass-panel">
        <div class="callout-title">
          <span class="ico">${svgIcon("footprints", 19)}</span>
          <span class="txt">${traveled.length} 次行程 · ${stCount} 个站名</span>
          <button class="callout-close" data-act="clear-focus" aria-label="关闭">${svgIcon("x", 15, 2.3)}</button>
        </div>
        ${heatScale}
        <div class="callout-row">
          <button class="btn-primary sm" data-act="toggle-heat">${svgIcon(app.heatEnabled ? "map" : "flame", 15)}<span>${app.heatEnabled ? "普通足迹" : "热力图"}</span></button>
          ${app.heatEnabled ? `<button class="btn-secondary sm" data-act="open-heat-list">区间次数</button>` : ""}
          <button class="btn-secondary sm" style="margin-left:auto" data-act="open-stats">足迹统计</button>
        </div>
      </div>`;
    }
  }

  // No focus: match HomeScreen.swift default bottom card
  if (app.page === "guangdong") {
    if (app.isWide) return "";
    return `<button class="gd-index-btn glass-panel" data-act="open-gd-sheet">
      <span class="ico">${svgIcon("list", 22)}</span>
      <span class="meta">
        <div class="main">线路与车站</div>
        <div class="sub">${app.showFuture ? `6 条运营线 · 1 条联络线 · ${app.meta?.gdFutureIDs?.length || 0} 段未开通` : "6 条运营线 · 东莞西联络线"}</div>
      </span>
      ${svgIcon("chevronUp", 18)}
    </button>`;
  }

  if (app.isWide) {
    return `<div class="wide-quick-actions">
      <button class="btn-primary" data-act="go-gd">${svgIcon("train", 17)}<span>私铁线网图</span></button>
      <button class="btn-glass" data-act="go-history">${svgIcon("footprints", 17)}<span>我的足迹</span></button>
    </div>`;
  }

  if (app.items.length) {
    const trip = app.items[0];
    return `<button class="recent-trip-card glass-panel" data-act="focus-recent">
      <span class="ico">${svgIcon("ticket", 22)}</span>
      <span class="meta">
        <div class="kicker">最近行程 · ${esc(RailTime.label(trip.travelDay, trip.precision))} · ${esc(trip.train || "未填车次")}</div>
        <div class="main">${esc(trip.origin.name)} → ${esc(trip.destination.name)}</div>
      </span>
      ${svgIcon("chevronRight", 18)}
    </button>`;
  }

  return `<button style="width:100%;text-align:left" data-act="add-trip">${scenicRailBannerHtml(0, 0, "home-float")}</button>`;
}

function wireCalloutActions(container, app) {
  container.querySelector('[data-act="clear-focus"]')?.addEventListener("click", () => {
    app.focus = null;
    app.map.focus = null;
    app.map.setPreview(null);
    app.map.requestRender(false);
    app.refreshTools();
  });
  container.querySelector('[data-act="from-station"]')?.addEventListener("click", () => {
    const st = app.focus.station;
    app.openEditor({ origin: { name: st.name, pin: [st.x, st.y] } });
  });
  container.querySelector('[data-act="to-station"]')?.addEventListener("click", () => {
    const st = app.focus.station;
    app.openEditor({ destination: { name: st.name, pin: [st.x, st.y] } });
  });
  container.querySelector('[data-act="station-lines"]')?.addEventListener("click", () => {
    const st = app.focus.station;
    app.openStationLinesSheet(st);
  });
  container.querySelectorAll('[data-act="focus-line"]').forEach((b) => {
    b.addEventListener("click", () => app.focusLineById(Number(b.dataset.lid)));
  });
  container.querySelector('[data-act="line-stations"]')?.addEventListener("click", () => {
    const lid = Number(container.querySelector('[data-act="line-stations"]').dataset.lid);
    app.openLineStationsSheet(lid);
  });
  container.querySelector('[data-act="open-detail"]')?.addEventListener("click", () => {
    const tid = container.querySelector('[data-act="open-detail"]').dataset.tid;
    const t = app.items.find((x) => x.id === tid);
    if (t) app.openTicketDetail(t);
  });
  container.querySelector('[data-act="add-trip"]')?.addEventListener("click", () => app.openEditor());
  container.querySelector('[data-act="focus-recent"]')?.addEventListener("click", () => {
    if (app.items[0]) app.focusTrip(app.items[0]);
  });
  container.querySelector('[data-act="toggle-heat"]')?.addEventListener("click", () => app.toggleHeat());
  container.querySelector('[data-act="open-heat-list"]')?.addEventListener("click", () => app.openHeatList([]));
  container.querySelector('[data-act="open-stats"]')?.addEventListener("click", () => app.openStats());
  container.querySelector('[data-act="open-gd-sheet"]')?.addEventListener("click", () => app.openGuangdongSheet());
  container.querySelector('[data-act="go-gd"]')?.addEventListener("click", () => app.openPage("guangdong"));
  container.querySelector('[data-act="go-history"]')?.addEventListener("click", () => app.openPage("history"));
}

export function renderGuangdongIndexHtml(app) {
  if (!app.meta) return "";
  const activeLines = app.meta.gdLineIDs.map((id) => app.meta.lines.find((l) => l.id === id)).filter(Boolean);
  const futureLines = app.meta.gdFutureIDs.map((id) => app.meta.lines.find((l) => l.id === id)).filter(Boolean);
  const curId = app.focus?.type === "line" ? app.focus.id : null;
  const item = (l) => `<button class="gd-line-item${curId === l.id ? " active" : ""}" data-gd-lid="${l.id}">
    ${lineKeyHtml(l.isUnopened, l.isUnopened ? "#365DAE" : "#1D4383")}
    <div class="main">
      <div class="title">${esc(l.gdName || l.title)}</div>
      <div class="sub">${esc(l.subname || (l.isUnopened ? "未开通" : `已核对 ${l.stopCount} 站`))}</div>
    </div>
    ${svgIcon("chevronRight", 16)}
  </button>`;
  return `
    <div class="wallet-header" style="margin-bottom:10px">
      ${mastheadHtml("guangdong")}
      <div class="top-actions">
        <button class="glass-circle sm" data-gd-act="back-map" aria-label="返回国铁">${svgIcon("map", 18)}</button>
        <button class="glass-circle sm" data-gd-act="settings" aria-label="设置与备份">${svgIcon("ellipsis", 18)}</button>
      </div>
    </div>
    <div class="gd-list-scroll">
      <div class="section-label"><span>广东城际 · 运营中</span><span>${activeLines.length}</span></div>
      ${activeLines.map(item).join("")}
      <div class="section-label" style="margin-top:8px"><span>广花 / 穗深南延 / 深铁城际 · 未开通</span><span>${futureLines.length}</span></div>
      <button class="gd-line-item" data-gd-act="airport-link">
        ${lineKeyHtml(true, "#365DAE")}
        <div class="main">
          <div class="title">穗深城际南延（两段合看）</div>
          <div class="sub">机前段 + 前皇段 · 深圳机场至皇岗口岸</div>
        </div>
        ${svgIcon("chevronRight", 16)}
      </button>
      ${futureLines.map(item).join("")}
    </div>
  `;
}
