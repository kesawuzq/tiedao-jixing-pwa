/**
 * Wallet view (iPhone portrait full-screen & iPad landscape left sidebar)
 * + TicketDetail sheet with swipe-left red × delete & confirmation.
 */

import {
  RailTime,
  TRACK_LABELS,
  journeyDayText,
  journeyMatches,
  journeyStops,
  journeyYear,
  stationKey,
} from "../models.js";
import { blueTicketMarkHtml, esc, mastheadHtml, scenicRailBannerHtml, svgIcon, trackColor } from "./icons.js";
import { showToast } from "./shell.js";

function ticketDurationText(j) {
  if (j.precision !== "年月日" || j.departure == null || j.arrival == null) return "";
  const off = j.arrivalDay != null ? RailTime.daysBetween(j.travelDay, j.arrivalDay) : (j.arrival < j.departure ? 1 : 0);
  const mins = off * 1440 + j.arrival - j.departure;
  if (mins <= 0) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}时${m}分` : `${m}分`;
}

function ticketCardHtml(j, { selected = false, compact = false } = {}) {
  const off = j.arrivalDay != null ? RailTime.daysBetween(j.travelDay, j.arrivalDay) : (j.departure != null && j.arrival != null && j.arrival < j.departure ? 1 : 0);
  const dur = ticketDurationText(j);
  const showFoot = !compact && (j.seat || j.fare);
  return `<div class="ticket-card${selected ? " selected" : ""}${compact ? " compact" : ""}" data-ticket-id="${esc(j.id)}">
    <div class="ticket-card-head">
      ${j.kind != null ? `<span class="ticket-dot" style="background:${trackColor(j.kind)}"></span>` : ""}
      <span class="ticket-train">${esc(j.train || "未填车次")}</span>
      ${j.kind != null ? `<span class="ticket-kind">${TRACK_LABELS[j.kind]}</span>` : ""}
      ${j.discontinued ? `<span class="ticket-discontinued">已停运</span>` : ""}
      <span class="ticket-date">${esc(journeyDayText(j))}</span>
    </div>
    <div class="ticket-card-body">
      <div class="ticket-end">
        <div class="st">${esc(j.origin.name)}</div>
        ${j.departure != null ? `<div class="tm">${RailTime.clock(j.departure)}</div>` : ""}
      </div>
      <div class="ticket-mid">
        ${svgIcon("arrowRight", 18, 2)}
        ${dur ? `<span class="dur">${dur}</span>` : ""}
      </div>
      <div class="ticket-end right">
        <div class="st">${esc(j.destination.name)}</div>
        ${j.arrival != null ? `<div class="tm">${RailTime.clock(j.arrival)}${off > 0 ? `<span class="day-off">+${off}天</span>` : ""}</div>` : ""}
      </div>
    </div>
    ${showFoot ? `<div class="ticket-card-foot"><span>${esc(j.seat)}</span><span>${j.fare ? `¥ ${esc(j.fare)}` : ""}</span></div>` : ""}
  </div>`;
}

export function renderWallet(container, app, wide) {
  const years = Array.from(new Set(app.items.map(journeyYear))).sort((a, b) => b.localeCompare(a));
  const results = app.items.filter(
    (j) => (!app.walletYear || journeyYear(j) === app.walletYear) && journeyMatches(j, app.walletSearch)
  );
  const visitedPlaces = new Set(
    app.items.flatMap((j) => journeyStops(j).map((s) => stationKey(s.name)).filter(Boolean))
  ).size;

  const listHtml = results.length
    ? results
        .map((j) => {
          const selected = wide && app.focus?.type === "trip" && app.focus.trip.id === j.id;
          return `<div class="ticket-swipe-wrap" data-swipe-id="${esc(j.id)}">
            <button class="ticket-delete-reveal" data-del-id="${esc(j.id)}" aria-label="删除车票">${svgIcon("x", 22, 2.5)}</button>
            <div class="ticket-swipe-inner" data-card-id="${esc(j.id)}">
              ${ticketCardHtml(j, { selected, compact: wide })}
            </div>
          </div>`;
        })
        .join("")
    : `<div class="empty-state">
        <div class="empty-icon">${svgIcon(app.items.length ? "search" : "ticket", 34, 1.6)}</div>
        <h3>${app.items.length ? "没有匹配的车票" : "车票夹还是空的"}</h3>
        <p>${app.items.length ? "试试其他站名、车次或年份。" : "填好出发站和到达站，就能收藏一张车票。"}</p>
        ${
          app.items.length
            ? `<button class="btn-secondary sm" id="btn-clear-wallet-filter">清除筛选</button>`
            : !wide
              ? `<button class="btn-primary sm" id="btn-empty-add">新增行程</button>`
              : ""
        }
      </div>`;

  container.innerHTML = `<div class="wallet-inner">
    <div class="wallet-header">
      ${mastheadHtml(wide ? (app.page === "history" ? "history" : "map") : "wallet")}
      <div class="top-actions">
        <button class="glass-circle sm" id="btn-wallet-stats" aria-label="足迹统计">${svgIcon("chart", 18, 2.1)}</button>
        <button class="glass-circle sm" id="btn-wallet-settings" aria-label="设置与备份">${svgIcon("ellipsis", 18, 2.1)}</button>
      </div>
    </div>
    <button id="btn-wallet-banner" style="width:100%;text-align:left">${scenicRailBannerHtml(app.items.length, visitedPlaces, wide ? "compact" : "")}</button>
    <div class="wallet-toolbar">
      ${wide ? blueTicketMarkHtml(true, true) : ""}
      <h2>${wide ? "车票夹" : "全部车票"}</h2>
      <span class="wallet-count">${results.length}</span>
      <span class="spacer"></span>
      <button class="btn-glass" id="btn-wallet-trains">${svgIcon("train", 14)}<span>车次查询</span></button>
      <select id="sel-wallet-year" class="btn-glass" aria-label="筛选年份" ${app.items.length ? "" : "disabled"}>
        <option value="">全部年份</option>
        ${years.map((y) => `<option value="${y}"${app.walletYear === y ? " selected" : ""}>${y}</option>`).join("")}
      </select>
    </div>
    <button class="scan-bar" id="btn-wallet-scan">
      ${svgIcon("camera", 19, 2)}
      <span class="main">拍照识票</span>
      <span class="sub">拍照或选照片</span>
      ${svgIcon("chevronRight", 15, 2.2)}
    </button>
    ${
      app.items.length
        ? `<div class="search-capsule">
            ${svgIcon("search", 16, 2)}
            <input id="inp-wallet-search" type="search" placeholder="搜索车次、车站、车型或备注" value="${esc(app.walletSearch)}" />
            ${app.walletSearch ? `<button class="clear-btn" id="btn-wallet-search-clear" aria-label="清除搜索">${svgIcon("x", 15)}</button>` : ""}
          </div>`
        : ""
    }
    <div class="wallet-list">${listHtml}</div>
    ${wide ? `<button class="btn-primary block" id="btn-wide-add">${svgIcon("plus", 19, 2.2)}<span>新增行程</span></button>` : ""}
  </div>`;

  container.querySelector("#btn-wallet-stats")?.addEventListener("click", () => app.openStats());
  container.querySelector("#btn-wallet-settings")?.addEventListener("click", () => app.openSettings());
  container.querySelector("#btn-wallet-banner")?.addEventListener("click", () => {
    if (!app.items.length) app.openEditor();
    else app.openPage("history");
  });
  container.querySelector("#btn-wallet-trains")?.addEventListener("click", () => app.openTrainFinder());
  container.querySelector("#btn-wallet-scan")?.addEventListener("click", () => app.openScanner());
  container.querySelector("#btn-wide-add")?.addEventListener("click", () => app.openEditor());
  container.querySelector("#btn-empty-add")?.addEventListener("click", () => app.openEditor());
  container.querySelector("#btn-clear-wallet-filter")?.addEventListener("click", () => {
    app.walletSearch = "";
    app.walletYear = "";
    app.refreshWallet();
  });
  container.querySelector("#sel-wallet-year")?.addEventListener("change", (e) => {
    app.walletYear = e.target.value;
    app.refreshWallet();
  });
  const sInp = container.querySelector("#inp-wallet-search");
  if (sInp) {
    sInp.addEventListener("input", (e) => {
      app.walletSearch = e.target.value;
      const pos = e.target.selectionStart;
      app.refreshWallet();
      const refocused = container.querySelector("#inp-wallet-search");
      if (refocused) {
        refocused.focus();
        refocused.setSelectionRange(pos, pos);
      }
    });
  }
  container.querySelector("#btn-wallet-search-clear")?.addEventListener("click", () => {
    app.walletSearch = "";
    app.refreshWallet();
  });

  // Swipe-left to reveal red × delete button (never auto-deletes on full swipe)
  let openSwipeEl = null;
  container.querySelectorAll(".ticket-swipe-inner").forEach((el) => {
    const id = el.dataset.cardId;
    let startX = 0;
    let startY = 0;
    let curX = 0;
    let dragging = false;
    let moved = false;

    el.addEventListener("pointerdown", (e) => {
      startX = e.clientX;
      startY = e.clientY;
      curX = el.dataset.open === "1" ? -74 : 0;
      dragging = true;
      moved = false;
    });
    el.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8 && !moved) {
        dragging = false;
        return;
      }
      if (Math.abs(dx) > 6) moved = true;
      const next = Math.max(-82, Math.min(0, curX + dx));
      el.style.transition = "none";
      el.style.transform = `translateX(${next}px)`;
    });
    const finish = (e) => {
      if (!dragging) return;
      dragging = false;
      el.style.transition = "";
      if (!moved) {
        if (el.dataset.open === "1") {
          el.dataset.open = "0";
          el.style.transform = "translateX(0)";
          openSwipeEl = null;
          return;
        }
        if (openSwipeEl && openSwipeEl !== el) {
          openSwipeEl.dataset.open = "0";
          openSwipeEl.style.transform = "translateX(0)";
          openSwipeEl = null;
        }
        const trip = app.items.find((x) => x.id === id);
        if (!trip) return;
        const alreadySelected = wide && app.focus?.type === "trip" && app.focus.trip.id === trip.id;
        if (wide && !alreadySelected) {
          app.focusTrip(trip);
        } else {
          app.openTicketDetail(trip);
        }
        return;
      }
      const dx = e.clientX - startX;
      const shouldOpen = curX + dx < -36;
      if (shouldOpen) {
        if (openSwipeEl && openSwipeEl !== el) {
          openSwipeEl.dataset.open = "0";
          openSwipeEl.style.transform = "translateX(0)";
        }
        el.dataset.open = "1";
        el.style.transform = "translateX(-74px)";
        openSwipeEl = el;
      } else {
        el.dataset.open = "0";
        el.style.transform = "translateX(0)";
        if (openSwipeEl === el) openSwipeEl = null;
      }
    };
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", () => {
      dragging = false;
      el.style.transition = "";
      el.style.transform = el.dataset.open === "1" ? "translateX(-74px)" : "translateX(0)";
    });
  });

  container.querySelectorAll("[data-del-id]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const trip = app.items.find((x) => x.id === btn.dataset.delId);
      if (trip) confirmDeleteTicket(app, trip);
    });
  });
}

export function confirmDeleteTicket(app, trip, onDeleted = null) {
  const msg = `删除这张车票？\n${journeyDayText(trip)} · ${trip.train || "未填车次"}\n${trip.origin.name} → ${trip.destination.name}\n\n（删除后 30 天内可在「设置与备份 → 本机可恢复的车票」中恢复）`;
  if (!window.confirm(msg)) return;
  app.deleteTicket(trip.id).then(() => {
    showToast("已删除车票（30 天内可恢复）");
    if (onDeleted) onDeleted();
  });
}

export function openTicketDetailSheet(app, trip) {
  const legs = app.routing ? app.routing.legs(trip) : [];
  const lineSummary = legs.length
    ? legs.map((lg) => (lg.selected ? lg.selected.title : lg.savedChoice === "none" ? "暂不点亮" : "暂未匹配")).join(" → ")
    : "—";
  const track = app.routing ? app.routing.savedTrack(trip) : trip.savedTrack;
  const missing = app.routing
    ? journeyStops(trip).filter((s) => !app.routing.resolve(app.routing.mapStop(trip, s)))
    : [];

  const kv = (k, v) => (v ? `<div class="kv-row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>` : "");
  const html = `
    ${ticketCardHtml(trip)}
    <div class="card-group">
      <div class="section-label"><span>行程信息</span></div>
      ${kv("车次", `${trip.train || "未填"}${trip.discontinued ? " · 已停运" : ""}`)}
      ${kv("出发", `${trip.origin.name} · ${journeyDayText(trip)}${trip.departure != null ? " " + RailTime.clock(trip.departure) : ""}`)}
      ${trip.via?.length ? kv("经停", trip.via.map((s) => s.name).join(" → ")) : ""}
      ${kv("到达", `${trip.destination.name}${trip.arrivalDay != null ? " · " + RailTime.label(trip.arrivalDay) : ""}${trip.arrival != null ? " " + RailTime.clock(trip.arrival) : ""}`)}
      ${kv("线路", lineSummary)}
      ${kv("里程", trip.rideKm ? `${trip.rideKm} 公里` : "")}
      ${kv("全程经由", track?.routeName || "")}
      ${trip.stock ? kv("车型", trip.stock.model) : ""}
      ${trip.stock ? kv("车组号", trip.stock.units) : ""}
      ${trip.stock ? kv("编组", trip.stock.formation) : ""}
      ${trip.stock ? kv("牵引机车", trip.stock.locomotive) : ""}
      ${trip.stock ? kv("配属", trip.stock.owner) : ""}
      ${trip.stock ? kv("担当", trip.stock.operatorName) : ""}
      ${trip.stock ? kv("车辆备注", trip.stock.notes) : ""}
      ${kv("席位", trip.seat)}
      ${kv("票价", trip.fare ? `¥ ${trip.fare}` : "")}
      ${kv("备注", trip.memo)}
    </div>
    ${
      missing.length
        ? `<div class="callout-sub" style="padding:0 6px">未定位的站点：${esc(missing.map((s) => s.name).join("、"))}。原站名已保留，可编辑补选同名站。</div>`
        : ""
    }
    <button class="btn-primary block" id="btn-detail-map">${svgIcon("map", 18)}<span>在地图上查看</span></button>
    <button class="btn-danger block" id="btn-detail-del">删除车票</button>
  `;

  const entry = app.sheets.push({
    title: "车票详情",
    html,
    rightBtn: {
      label: "编辑",
      onClick: () => {
        app.sheets.pop();
        app.openEditor(trip, true);
      },
    },
    onMount: ({ body }) => {
      body.querySelector("#btn-detail-map").addEventListener("click", () => {
        app.sheets.clear();
        app.focusTrip(trip);
      });
      body.querySelector("#btn-detail-del").addEventListener("click", () => {
        confirmDeleteTicket(app, trip, () => app.sheets.pop());
      });
    },
  });
  return entry;
}
