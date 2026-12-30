/**
 * Reusable SVG icon marks & visual components for 《铁道纪行》 PWA.
 * Exact visual parity with RailJournal/Style.swift & JournalMarks.swift.
 */

export function esc(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const ICONS = {
  map: `<path d="M9 18l-6 3V6l6-3 6 3 6-3v15l-6 3-6-3z"/><path d="M9 3v15M15 6v15"/>`,
  train: `<rect x="5" y="3" width="14" height="14" rx="4"/><path d="M5 11h14M9 17l-2 4M15 17l2 4"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/>`,
  footprints: `<circle cx="7.5" cy="18.5" r="2.2"/><circle cx="16.5" cy="5.5" r="2.2"/><path d="M9.7 18.5H14a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h4.3"/>`,
  ticket: `<path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 1 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 1 0 0-4V8z"/><path d="M13 6v12" stroke-dasharray="2.2 2.2"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  minus: `<path d="M5 12h14"/>`,
  search: `<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>`,
  ellipsis: `<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>`,
  viewfinder: `<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="2.5"/>`,
  chart: `<path d="M5 20V10M12 20V4M19 20v-7"/>`,
  camera: `<path d="M4 8h3l2-2h6l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"/><circle cx="12" cy="14" r="3.5"/>`,
  chevronRight: `<path d="M9 6l6 6-6 6"/>`,
  chevronUp: `<path d="M6 15l6-6 6 6"/>`,
  chevronDown: `<path d="M6 9l6 6 6-6"/>`,
  x: `<path d="M6 6l12 12M18 6L6 18"/>`,
  pin: `<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>`,
  list: `<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/>`,
  flame: `<path d="M12 3c2 3.5 5 5.6 5 10a5 5 0 0 1-10 0c0-2.5 1.3-4.6 2.5-6 0 2 1.2 2.8 1.2 2.8S12 7 12 3z"/>`,
  route: `<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H13a3 3 0 0 0 3-3V9a3 3 0 0 0-3-3h-2"/>`,
  bolt: `<path d="M13 2L4 14h7l-1 8 10-12h-7l0-8z"/>`,
  download: `<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>`,
  upload: `<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>`,
  trash: `<path d="M4 7h16M9 7V4h6v3M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/>`,
  arrowRight: `<path d="M5 12h14M13 6l6 6-6 6"/>`,
  swap: `<path d="M7 7h12l-3-3M17 17H5l3 3"/>`,
  edit: `<path d="M4 20h4l10.5-10.5a2 2 0 0 0-2.8-2.8L5 17.2V20z"/>`,
  check: `<path d="M5 12.5l4.5 4.5L19 7"/>`,
  refresh: `<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>`,
};

export function svgIcon(name, size = 20, strokeWidth = 2) {
  const body = ICONS[name] || "";
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function footprintsMarkSvg(size = 40) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M8 39H29C37 39 37 27 29 27H16C8 27 8 15 16 15H34" stroke="#7034E9" stroke-width="4.3" stroke-linecap="round"/>
    <path d="M34 1.5L45 5.3Q47.3 6 45 7L34 10Z" fill="#7034E9"/>
    <rect x="32.5" y="1" width="3" height="14" rx="1.5" fill="#112A53"/>
    <circle cx="8" cy="39" r="5" fill="#FFFFFF" stroke="#112A53" stroke-width="3.4"/>
    <circle cx="34" cy="15" r="5" fill="#FFFFFF" stroke="#112A53" stroke-width="3.4"/>
  </svg>`;
}

export function blueTicketMarkHtml(small = false, fanned = true) {
  return `<div class="blue-ticket-mark${small ? " sm" : ""}${fanned ? " fanned" : ""}" aria-hidden="true">
    <img class="tk-back" src="./assets/blue-ticket.webp" alt="" />
    <img class="tk-front" src="./assets/shenzhen-ticket.webp" alt="" />
  </div>`;
}

export function mastheadHtml(page) {
  let mark = "";
  let title = "国铁线网图";
  if (page === "map") {
    mark = `<span class="masthead-mark"><img src="./assets/national-train.webp" alt="" /></span>`;
    title = "国铁线网图";
  } else if (page === "guangdong") {
    mark = `<span class="masthead-mark"><img src="./assets/intercity-train.webp" alt="" /></span>`;
    title = "私铁线网图";
  } else if (page === "history") {
    mark = `<span class="masthead-mark footprints">${footprintsMarkSvg(40)}</span>`;
    title = "我的足迹";
  } else {
    mark = blueTicketMarkHtml(false, true);
    title = "车票夹";
  }
  return `<div class="masthead">${mark}<span class="masthead-title">${title}</span></div>`;
}

export function scenicRailBannerHtml(count, places, extraClass = "") {
  const inner = count === 0
    ? `<div class="title">记录第一程</div><div class="sub">旧车票也能补录</div>`
    : `<div class="sub">我的足迹</div>
       <div class="nums"><strong>${count}</strong><span>程</span><span>·</span><strong>${places}</strong><span>站</span></div>`;
  return `<div class="summary-banner ${extraClass}">
    <div class="scenic-wrap">
      <svg class="scenic-svg" viewBox="0 0 285 120" fill="none" aria-hidden="true">
        <circle cx="195" cy="36" r="22" fill="#FFB15E"/>
        <rect x="149" y="33" width="51" height="3" rx="1.5" fill="#FFFEF2" opacity="0.77"/>
        <rect x="131" y="39" width="39" height="2" rx="1" fill="#FFFEF2" opacity="0.77"/>
        <path d="M5 106C65 97 77 30 95 49C138 70 125 33 178 59C215 84 234 22 285 20V131H0Z" fill="#BAD1EE"/>
        <path d="M5 106C65 107 108 40 126 59C169 80 156 43 209 69C246 94 265 32 285 30V131H0Z" fill="#83A7D1"/>
        <path d="M5 106C65 117 139 50 157 69C200 90 187 53 240 79C265 94 275 50 285 40V131H0Z" fill="#476FA5"/>
        <rect x="72" y="93" width="7" height="32" fill="#163970" opacity="0.86"/>
        <rect x="68" y="95" width="15" height="5" rx="2" fill="#163970" opacity="0.80"/>
        <rect x="120" y="93" width="7" height="32" fill="#163970" opacity="0.86"/>
        <rect x="116" y="95" width="15" height="5" rx="2" fill="#163970" opacity="0.80"/>
        <rect x="168" y="93" width="7" height="32" fill="#163970" opacity="0.86"/>
        <rect x="164" y="95" width="15" height="5" rx="2" fill="#163970" opacity="0.80"/>
        <rect x="216" y="93" width="7" height="32" fill="#163970" opacity="0.86"/>
        <rect x="212" y="95" width="15" height="5" rx="2" fill="#163970" opacity="0.80"/>
        <rect x="264" y="93" width="7" height="32" fill="#163970" opacity="0.86"/>
        <rect x="260" y="95" width="15" height="5" rx="2" fill="#163970" opacity="0.80"/>
        <rect x="40" y="91" width="245" height="4" fill="#163970"/>
        <rect x="40" y="89" width="245" height="2" fill="#FFFEF2"/>
      </svg>
    </div>
    <img class="arriving-train" src="./assets/side-train.webp" alt="" />
    <div class="counters">${inner}</div>
  </div>`;
}

export function trackColor(kind) {
  return kind === 1 ? "#DF202D" : kind === 2 ? "#355BC5" : "#474D57";
}

export function trackMarkHtml(kind) {
  return `<span class="track-mark" style="color:${trackColor(kind)}"></span>`;
}

export function lineKeyHtml(pending = false, color = "#15366B") {
  return `<span class="line-key${pending ? " pending" : ""}" style="${pending ? `color:${color}` : `background:${color}`}"></span>`;
}
