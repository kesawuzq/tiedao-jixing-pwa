/**
 * Touch-first 60fps Canvas 2D Map Renderer for 《铁道纪行》 PWA (ES Module).
 *
 * Faithfully ports WindowsApp/web/map_renderer.js & RailJournal/MapRendering.swift:
 * - Compact binary LOD 0/1/2 geometry with progressive enhancement
 * - Dual-buffer offscreen transform + wide overview underlay
 * - Native multi-touch 2-finger pinch-to-zoom & simultaneous pan
 * - 1-finger inertial glide & double-tap zoom
 * - HSR #DF202D, Conventional #474D57, Intercity #355BC5, Ridden #7137E8, 5-band Heatmap
 * - Pearl River Delta meridian convergence rotation (bearing = 0.0845 rad)
 */

const TRACK_COLORS = {
  0: "#474D57",
  1: "#DF202D",
  2: "#355BC5",
};
const OCEAN_COLOR = "#C8DFF5";
const SOIL_COLOR = "#FAFBFE";
const DEEP_BLUE = "#163E7A";
const INK_COLOR = "#132747";
const RIDDEN_COLOR = "#7137E8";
const GD_PRIORITY = [
  "广州白云", "深圳机场", "肇庆", "惠州北", "花都", "番禺", "东莞西", "琶洲", "新塘南", "飞霞",
  "竹料", "白云机场北", "佛山西", "广州莲花山", "清城", "西平西", "小金口", "虎门北", "花城街",
  "广州东", "前海", "新大", "坪地", "五和", "皇岗口岸", "龙城", "深圳坪山", "聚龙",
];
const GD_NAMES_SET = new Set([
  "穗深城际线", "广肇城际线", "广惠城际线", "广清城际线", "广州东环城际线", "琶莲城际线", "东莞西联络线",
]);
const LABEL_FONT = (weight, size) => `${weight} ${size}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei UI", sans-serif`;

function hexToRgba(hex, alpha) {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function parseGeomBinary(buffer) {
  const dv = new DataView(buffer);
  let off = 0;
  const featureCount = dv.getUint32(off, true);
  off += 4;
  const map = new Map();
  for (let i = 0; i < featureCount; i += 1) {
    const id = dv.getUint32(off, true);
    const layer = dv.getUint32(off + 4, true);
    const subCount = dv.getUint32(off + 8, true);
    off += 12;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const polys = new Array(subCount);
    for (let s = 0; s < subCount; s += 1) {
      const n = dv.getUint32(off, true);
      off += 4;
      const arr = new Float32Array(n * 2);
      for (let k = 0; k < n; k += 1) {
        const x = dv.getInt32(off, true) / 100;
        const y = dv.getInt32(off + 4, true) / 100;
        off += 8;
        arr[k * 2] = x;
        arr[k * 2 + 1] = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      polys[s] = arr;
    }
    map.set(id, { id, layer, polys, bounds: subCount ? [minX, minY, maxX, maxY] : null });
  }
  return map;
}

function boundsIntersect(a, b) {
  if (!a || !b) return false;
  return !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
}

function unionBounds(a, b) {
  if (!a) return b ? [...b] : null;
  if (!b) return [...a];
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function polysBounds(polylines) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let found = false;
  for (const poly of polylines) {
    for (const pt of poly) {
      found = true;
      if (pt[0] < minX) minX = pt[0];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    }
  }
  return found ? [minX, minY, maxX, maxY] : null;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export class RailMapRenderer {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.cb = callbacks;

    this.meta = null;
    this.lineById = new Map();
    this.stationById = new Map();
    this.lods = [null, null, null];
    this.relief = null;
    this.reliefReady = false;

    this.width = 1;
    this.height = 1;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.padding = { top: 96, left: 0, bottom: 160, right: 0 };
    this.anchor = { x: 0, y: 0 };
    this.scale = 0.2;

    this.tab = "map";
    this.tracks = new Set([0, 1, 2]);
    this.showFuture = true;
    this.heatMode = false;

    this.footprintPieces = [];
    this.oldPieces = [];
    this.heatmap = null;
    this.focus = null;
    this.preview = null;

    this.buffer = document.createElement("canvas");
    this.bctx = this.buffer.getContext("2d");
    this.bufCam = null;
    this.overviewBuffer = document.createElement("canvas");
    this.octx = this.overviewBuffer.getContext("2d");
    this.overviewCam = null;
    this.overviewTimer = null;

    this.hits = [];
    this.rafId = null;
    this.settleTimer = null;
    this.isMoving = false;
    this.flyRaf = null;
    this.inertiaRaf = null;
    this.reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Multi-touch state
    this.activePointers = new Map();
    this.pinchPrev = null;
    this.dragState = null;
    this.dragSamples = [];
    this.movedDuringDrag = false;
    this.lastTapTime = 0;
    this.lastTapPos = { x: 0, y: 0 };

    this.bindEvents();
    this.resize();
  }

  get regional() {
    return this.tab === "guangdong";
  }

  get bearing() {
    return this.regional ? 0.0845 : 0;
  }

  get clip() {
    const p = this.padding;
    const x = p.left;
    const y = p.top;
    const w = Math.max(120, this.width - p.left - p.right);
    const h = Math.max(120, this.height - p.top - p.bottom);
    return { x, y, w, h, midX: x + w / 2, midY: y + h / 2 };
  }

  get detailLod() {
    const target = this.scale < 0.26 ? 0 : this.scale < 1.25 ? 1 : 2;
    for (let l = target; l >= 0; l -= 1) {
      if (this.lods[l]) return l;
    }
    return 0;
  }

  setMeta(meta) {
    this.meta = meta;
    this.lineById.clear();
    for (const l of meta.lines) this.lineById.set(l.id, l);
    this.stationById.clear();
    for (const s of meta.stations) this.stationById.set(s.id, s);
    this.home(false);
  }

  setLod(lod, buffer) {
    this.lods[lod] = parseGeomBinary(buffer);
    if (lod === 0) this.home(false);
    this.requestRender(false);
  }

  loadRelief(url) {
    const img = new Image();
    img.onload = () => {
      this.relief = img;
      this.reliefReady = true;
      this.requestRender(false);
    };
    img.src = url;
  }

  setPadding(pad) {
    const prev = this.padding;
    if (prev.top === pad.top && prev.left === pad.left && prev.bottom === pad.bottom && prev.right === pad.right) {
      return;
    }
    this.padding = { ...pad };
    if (this.meta && this.scale > 0) {
      this.clampCamera();
      this.requestRender(false);
    }
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.buffer.width = this.canvas.width;
    this.buffer.height = this.canvas.height;
    this.overviewBuffer.width = Math.max(1, Math.floor(this.width * 0.72));
    this.overviewBuffer.height = Math.max(1, Math.floor(this.height * 0.72));
    this.bufCam = null;
    this.overviewCam = null;
    if (this.meta && this.scale > 0) {
      this.clampCamera();
      this.requestRender(false);
    }
  }

  stopAnimations() {
    if (this.flyRaf != null) {
      cancelAnimationFrame(this.flyRaf);
      this.flyRaf = null;
    }
    if (this.inertiaRaf != null) {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
    }
  }

  worldToScreen(wx, wy, cam) {
    const c = cam || { anchor: this.anchor, scale: this.scale, bearing: this.bearing, clip: this.clip };
    const dx = wx - c.anchor.x;
    const dy = wy - c.anchor.y;
    const cos = Math.cos(c.bearing), sin = Math.sin(c.bearing);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    return [rx * c.scale + c.clip.midX, ry * c.scale + c.clip.midY];
  }

  screenToWorld(sx, sy) {
    const cl = this.clip;
    const dx = sx - cl.midX;
    const dy = sy - cl.midY;
    const cos = Math.cos(-this.bearing), sin = Math.sin(-this.bearing);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    return [rx / this.scale + this.anchor.x, ry / this.scale + this.anchor.y];
  }

  worldRect(sx0, sy0, sx1, sy1) {
    const pts = [
      this.screenToWorld(sx0, sy0),
      this.screenToWorld(sx1, sy0),
      this.screenToWorld(sx0, sy1),
      this.screenToWorld(sx1, sy1),
    ];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return [minX, minY, maxX, maxY];
  }

  clampCamera() {
    if (!this.meta) return;
    const nb = this.meta.networkBounds;
    const cl = this.clip;
    const minS = Math.min((cl.w - 28) / (nb[2] - nb[0]), (cl.h - 28) / (nb[3] - nb[1]));
    this.scale = Math.min(36, Math.max(Math.max(0.03, minS), this.scale));
    this.anchor.x = Math.min(nb[2] + 30, Math.max(nb[0] - 30, this.anchor.x));
    this.anchor.y = Math.min(nb[3] + 30, Math.max(nb[1] - 30, this.anchor.y));
  }

  _computeFit(rect, margin = 26) {
    const cl = this.clip;
    const rw = Math.max(1, rect[2] - rect[0]);
    const rh = Math.max(1, rect[3] - rect[1]);
    return {
      anchor: { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2 },
      scale: Math.min(32, Math.max(60, cl.w - 2 * margin) / rw, Math.max(60, cl.h - 2 * margin) / rh),
    };
  }

  fitBounds(rect, margin = 26) {
    if (!rect || !this.meta) { this.home(false); return; }
    const f = this._computeFit(rect, margin);
    this.anchor = f.anchor;
    this.scale = f.scale;
    this.clampCamera();
  }

  flyTo(targetAnchor, targetScale, duration = 340) {
    this.stopAnimations();
    clearTimeout(this.settleTimer);
    if (!this.meta) return;
    const nb = this.meta.networkBounds;
    const cl = this.clip;
    const minS = Math.min((cl.w - 28) / (nb[2] - nb[0]), (cl.h - 28) / (nb[3] - nb[1]));
    const endScale = Math.min(36, Math.max(Math.max(0.03, minS), targetScale));
    const endX = Math.min(nb[2] + 30, Math.max(nb[0] - 30, targetAnchor.x));
    const endY = Math.min(nb[3] + 30, Math.max(nb[1] - 30, targetAnchor.y));

    if (this.reduceMotion || !this.bufCam || duration <= 0 || this.bufCam.bearing !== this.bearing) {
      this.anchor = { x: endX, y: endY };
      this.scale = endScale;
      this.clampCamera();
      this.requestRender(false);
      return;
    }

    const startX = this.anchor.x;
    const startY = this.anchor.y;
    const startLog = Math.log(this.scale);
    const endLog = Math.log(endScale);
    if (Math.hypot(endX - startX, endY - startY) * this.scale < 2 && Math.abs(endLog - startLog) < 0.01) {
      this.anchor = { x: endX, y: endY };
      this.scale = endScale;
      this.requestRender(false);
      return;
    }

    const t0 = performance.now();
    this.isMoving = true;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      this.anchor.x = startX + (endX - startX) * ease;
      this.anchor.y = startY + (endY - startY) * ease;
      this.scale = Math.exp(startLog + (endLog - startLog) * ease);
      this.blitCached();
      if (p < 1) {
        this.flyRaf = requestAnimationFrame(step);
      } else {
        this.flyRaf = null;
        this.isMoving = false;
        this.clampCamera();
        this.scheduleFullPaint();
      }
    };
    this.flyRaf = requestAnimationFrame(step);
  }

  home(animate = false) {
    if (!this.meta) return;
    let targetRect = this.meta.networkBounds;
    let margin = 16;
    if (this.regional) {
      const ids = this.showFuture
        ? [...this.meta.gdLineIDs, ...this.meta.gdFutureIDs]
        : this.meta.gdLineIDs;
      let box = null;
      for (const id of ids) {
        const l = this.lineById.get(id);
        if (l && l.bounds) box = unionBounds(box, l.bounds);
      }
      if (box) {
        targetRect = box;
        margin = 28;
      }
    }
    if (animate) {
      const fit = this._computeFit(targetRect, margin);
      this.flyTo(fit.anchor, fit.scale, 340);
    } else {
      this.stopAnimations();
      this.fitBounds(targetRect, margin);
      this.requestRender(false);
    }
  }

  zoomBy(factor, sx, sy) {
    const cl = this.clip;
    const px = sx != null ? sx : cl.midX;
    const py = sy != null ? sy : cl.midY;
    const [wx0, wy0] = this.screenToWorld(px, py);
    this.scale *= factor;
    this.clampCamera();
    const [wx1, wy1] = this.screenToWorld(px, py);
    this.anchor.x += wx0 - wx1;
    this.anchor.y += wy0 - wy1;
    this.clampCamera();
  }

  zoomByAnimated(factor, sx, sy) {
    if (!this.meta) return;
    const cl = this.clip;
    const px = sx != null ? sx : cl.midX;
    const py = sy != null ? sy : cl.midY;
    const [wx0, wy0] = this.screenToWorld(px, py);
    const nb = this.meta.networkBounds;
    const minS = Math.min((cl.w - 28) / (nb[2] - nb[0]), (cl.h - 28) / (nb[3] - nb[1]));
    const targetScale = Math.min(36, Math.max(Math.max(0.03, minS), this.scale * factor));
    const dx = px - cl.midX;
    const dy = py - cl.midY;
    const cos = Math.cos(-this.bearing), sin = Math.sin(-this.bearing);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    this.flyTo({ x: wx0 - rx / targetScale, y: wy0 - ry / targetScale }, targetScale, 240);
  }

  focusStation(st) {
    this.focus = { type: "station", station: st };
    this.flyTo({ x: st.x, y: st.y }, Math.max(this.scale, 3.8), 340);
  }

  focusLine(lineDetail, stopId = null) {
    this.focus = { type: "line", id: lineDetail.id, detail: lineDetail, stopId };
    if (stopId != null) {
      const st = this.stationById.get(stopId);
      if (st) {
        const sc = lineDetail.name === "穗深城际机前段" || lineDetail.name === "穗深城际前皇段" ? 24 : 5;
        this.flyTo({ x: st.x, y: st.y }, sc, 340);
        return;
      }
    }
    const box = lineDetail.bounds ? [...lineDetail.bounds] : null;
    if (box) {
      const f = this._computeFit(box, 36);
      this.flyTo(f.anchor, f.scale, 340);
    } else {
      this.home(true);
    }
  }

  focusAirportLink() {
    this.focus = { type: "airportLink" };
    let box = null;
    for (const id of this.meta.airportLineIDs || []) {
      const l = this.lineById.get(id);
      if (l && l.bounds) box = unionBounds(box, l.bounds);
    }
    if (box) {
      const f = this._computeFit(box, 44);
      this.flyTo(f.anchor, f.scale, 340);
    }
  }

  focusTrip(trip, footprint) {
    this.focus = { type: "trip", trip, polylines: footprint?.polylines || [], stations: footprint?.focusStations || [] };
    let box = footprint?.bounds ? [...footprint.bounds] : null;
    for (const s of this.focus.stations) {
      box = unionBounds(box, [s.x - 1, s.y - 1, s.x + 1, s.y + 1]);
    }
    if (box) {
      const f = this._computeFit(box, 42);
      this.flyTo(f.anchor, f.scale, 360);
    } else {
      this.home(true);
    }
  }

  focusHistory() {
    this.focus = { type: "history" };
    let box = null;
    for (const p of this.footprintPieces) box = unionBounds(box, polysBounds(p.paths));
    if (box) {
      const f = this._computeFit(box, 38);
      this.flyTo(f.anchor, f.scale, 360);
    } else {
      this.home(true);
    }
  }

  setPreview(polylines, label = "", color = RIDDEN_COLOR, fit = true) {
    if (!polylines || !polylines.length) {
      this.preview = null;
      this.requestRender(false);
      return;
    }
    this.preview = { polylines, label, color };
    if (fit) {
      let box = null;
      for (const group of polylines) {
        box = unionBounds(box, polysBounds(group));
      }
      if (box) {
        const f = this._computeFit(box, 48);
        this.flyTo(f.anchor, f.scale, 340);
        return;
      }
    }
    this.requestRender(false);
  }

  fitBoundsAnimated(rect, margin = 52) {
    if (!rect || !this.meta) return;
    const f = this._computeFit(rect, margin);
    this.flyTo(f.anchor, f.scale, 340);
  }

  requestRender(interactive) {
    this.isMoving = Boolean(interactive);
    if (interactive && this.bufCam) {
      this.blitCached();
      clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => {
        this.isMoving = false;
        this.scheduleFullPaint();
      }, 90);
      return;
    }
    clearTimeout(this.settleTimer);
    this.scheduleFullPaint();
  }

  scheduleFullPaint() {
    if (this.rafId != null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.paintFull();
    });
  }

  blitCached() {
    const ctx = this.ctx;
    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = OCEAN_COLOR;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const ov = this.overviewCam;
    if (ov && ov.bearing === this.bearing && ov.regional === this.regional) {
      const ovRatio = this.scale / ov.scale;
      const [vx0, vy0] = this.worldToScreen(ov.anchor.x, ov.anchor.y, ov);
      const [vx1, vy1] = this.worldToScreen(ov.anchor.x, ov.anchor.y);
      const scaleX = ovRatio / ov.pixelRatio;
      ctx.setTransform(scaleX * dpr, 0, 0, scaleX * dpr, (vx1 - vx0 * ovRatio) * dpr, (vy1 - vy0 * ovRatio) * dpr);
      ctx.drawImage(this.overviewBuffer, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    const prev = this.bufCam;
    if (!prev || prev.bearing !== this.bearing) {
      this.scheduleFullPaint();
      return;
    }
    const ratio = this.scale / prev.scale;
    const [ox0, oy0] = this.worldToScreen(prev.anchor.x, prev.anchor.y, prev);
    const [ox1, oy1] = this.worldToScreen(prev.anchor.x, prev.anchor.y);
    ctx.setTransform(ratio, 0, 0, ratio, (ox1 - ox0 * ratio) * dpr, (oy1 - oy0 * ratio) * dpr);
    ctx.drawImage(this.buffer, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  _scheduleOverview() {
    clearTimeout(this.overviewTimer);
    this.overviewTimer = setTimeout(() => {
      if (!this.meta || !this.lods[0] || this.isMoving || this.dragState) return;
      const ovW = this.overviewBuffer.width;
      const pixelRatio = ovW / Math.max(1, this.width);
      const ovScale = Math.max(0.04, this.scale * 0.42);
      const ovClip = { x: 0, y: 0, w: this.width, h: this.height, midX: this.clip.midX, midY: this.clip.midY };
      const ovCam = {
        anchor: { x: this.anchor.x, y: this.anchor.y },
        scale: ovScale,
        bearing: this.bearing,
        clip: ovClip,
        pixelRatio,
        regional: this.regional,
      };
      const c = this.octx;
      c.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      c.fillStyle = OCEAN_COLOR;
      c.fillRect(0, 0, this.width, this.height);
      c.save();
      c.translate(ovClip.midX, ovClip.midY);
      if (ovCam.bearing !== 0) c.rotate(ovCam.bearing);
      c.scale(ovScale, ovScale);
      c.translate(-ovCam.anchor.x, -ovCam.anchor.y);
      c.lineJoin = "round";
      c.lineCap = "round";
      const geom = this.lods[0];
      for (const g of geom.values()) {
        if (g.layer < 3 || g.layer >= 6) continue;
        this._strokeFlatPolys(c, g.polys);
        if (g.layer === 5) {
          c.strokeStyle = "rgba(153,184,221,0.65)";
          c.lineWidth = 0.7 / ovScale;
          c.stroke();
        } else {
          c.fillStyle = g.layer === 3 ? SOIL_COLOR : OCEAN_COLOR;
          c.fill("evenodd");
        }
      }
      for (const kind of [0, 1, 2]) {
        if (!this.regional && !this.tracks.has(kind)) continue;
        c.beginPath();
        for (const l of this.meta.lines) {
          if (l.layer !== kind || l.isUnopened) continue;
          const g = geom.get(l.id);
          if (!g) continue;
          for (const arr of g.polys) {
            if (arr.length < 4) continue;
            c.moveTo(arr[0], arr[1]);
            for (let k = 2; k < arr.length; k += 2) c.lineTo(arr[k], arr[k + 1]);
          }
        }
        c.strokeStyle = this.regional ? "rgba(147,156,169,0.42)" : hexToRgba(TRACK_COLORS[kind], 0.52);
        c.lineWidth = (kind === 0 ? 0.7 : 1.05) / ovScale;
        c.stroke();
      }
      c.restore();
      this.overviewCam = ovCam;
    }, 120);
  }

  _strokeFlatPolys(c, polys) {
    c.beginPath();
    for (let i = 0; i < polys.length; i += 1) {
      const arr = polys[i];
      if (arr.length < 4) continue;
      c.moveTo(arr[0], arr[1]);
      for (let k = 2; k < arr.length; k += 2) c.lineTo(arr[k], arr[k + 1]);
    }
  }

  _strokeTuplePolys(c, polyGroups) {
    c.beginPath();
    for (const poly of polyGroups) {
      if (poly.length < 2) continue;
      c.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i += 1) c.lineTo(poly[i][0], poly[i][1]);
    }
  }

  paintFull() {
    if (!this.meta) return;
    const lod = this.detailLod;
    const geom = this.lods[lod];
    if (!geom) return;

    const c = this.bctx;
    const dpr = this.dpr;
    const cl = this.clip;
    const visible = this.worldRect(-20, -20, this.width + 20, this.height + 20);
    const scale = this.scale;
    const bearing = this.bearing;
    const regional = this.regional;
    const showFuture = this.showFuture;
    const selectedLineId = this.focus && this.focus.type === "line" ? this.focus.id : null;
    const onFootprint = this.focus && (this.focus.type === "trip" || this.focus.type === "history");
    const isHeat = this.heatMode && this.tab === "history" && this.heatmap && !this.preview;
    const hasLit = this.footprintPieces.length > 0;

    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = OCEAN_COLOR;
    c.fillRect(0, 0, this.width, this.height);

    c.save();
    c.translate(cl.midX, cl.midY);
    if (bearing !== 0) c.rotate(bearing);
    c.scale(scale, scale);
    c.translate(-this.anchor.x, -this.anchor.y);
    c.lineJoin = "round";
    c.lineCap = "round";

    // 1. Geography
    for (const g of geom.values()) {
      if (g.layer < 3 || !boundsIntersect(g.bounds, visible)) continue;
      if (g.layer >= 6) {
        if (scale <= 0.68) continue;
        if (g.layer === 9 && scale < 6) continue;
        this._strokeFlatPolys(c, g.polys);
        if (g.layer === 6) {
          c.fillStyle = SOIL_COLOR;
          c.fill();
        } else if (g.layer === 9) {
          c.strokeStyle = "rgba(218,223,234,0.83)";
          c.lineWidth = (scale > 16 ? 0.92 : 0.55) / scale;
          c.stroke();
        } else {
          c.fillStyle = OCEAN_COLOR;
          c.fill("evenodd");
        }
        continue;
      }
      this._strokeFlatPolys(c, g.polys);
      if (g.layer === 5) {
        c.strokeStyle = "rgba(153,184,221,0.78)";
        c.lineWidth = (lod === 0 ? 0.65 : 1.15) / scale;
        c.stroke();
      } else {
        c.fillStyle = g.layer === 3 ? SOIL_COLOR : OCEAN_COLOR;
        c.fill("evenodd");
        if (g.layer === 3 && !regional && this.reliefReady) {
          c.save();
          c.globalCompositeOperation = "multiply";
          c.globalAlpha = lod === 2 ? 0.065 : 0.18;
          c.drawImage(this.relief, -3750, -3000, 7500, 6000);
          c.restore();
        }
      }
    }

    // 2. Network lines
    const faded = selectedLineId != null || onFootprint || Boolean(this.preview);
    for (const kind of [0, 1, 2]) {
      if (!regional && !this.tracks.has(kind)) continue;
      for (const future of [false, true]) {
        if (future && !showFuture) continue;
        c.beginPath();
        let any = false;
        for (const l of this.meta.lines) {
          if (l.layer !== kind || l.isUnopened !== future) continue;
          if (regional && (l.onDiagram || l.gdExtra)) continue;
          if (l.id === selectedLineId) continue;
          const g = geom.get(l.id);
          if (!g || !boundsIntersect(g.bounds, visible)) continue;
          any = true;
          for (const arr of g.polys) {
            if (arr.length < 4) continue;
            c.moveTo(arr[0], arr[1]);
            for (let k = 2; k < arr.length; k += 2) c.lineTo(arr[k], arr[k + 1]);
          }
        }
        if (!any) continue;
        const a = faded ? 0.21 : hasLit ? (kind === 0 ? 0.46 : 0.40) : kind === 0 ? 0.69 : 0.91;
        if (regional || isHeat) {
          c.strokeStyle = `rgba(147,156,169,${faded ? 0.30 : 0.49})`;
        } else {
          c.strokeStyle = hexToRgba(TRACK_COLORS[kind], future && !faded ? Math.min(0.85, a + 0.22) : a);
        }
        let width = kind === 0 ? 0.74 : kind === 1 ? 1.14 : 1.65;
        if (lod === 1) width *= 1.45;
        if (lod === 2) width *= 2.1;
        if (regional) width = scale > 9 ? 1.35 : 0.88;
        if (future) {
          c.lineCap = "butt";
          c.setLineDash(lod === 0 ? [3.4 / scale, 2.8 / scale] : [5.7 / scale, 4.2 / scale]);
        } else {
          c.lineCap = "round";
          c.setLineDash([]);
        }
        c.lineWidth = width / scale;
        c.stroke();
      }
    }
    c.setLineDash([]);
    c.lineCap = "round";

    // 3. Regional highlighted lines
    if (regional) {
      const regIds = showFuture ? [...this.meta.gdLineIDs, ...this.meta.gdFutureIDs] : this.meta.gdLineIDs;
      const anySelected = selectedLineId != null || (this.focus && this.focus.type === "airportLink");
      for (const id of regIds) {
        if (id === selectedLineId) continue;
        const l = this.lineById.get(id);
        const g = (this.lods[2] || geom).get(id);
        if (!l || !g || !boundsIntersect(g.bounds, visible)) continue;
        const isPair = this.focus && this.focus.type === "airportLink" && l.shenzhenExtension;
        const alpha = anySelected && !isPair ? 0.29 : 0.96;
        const color = l.isUnopened ? "#365DAE" : "#1D4383";
        const width = scale > 4 ? 3.4 : 2.7;
        if (l.isUnopened) {
          c.lineCap = "butt";
          c.setLineDash([(scale > 4 ? 8 : 6) / scale, (scale > 4 ? 4.4 : 3.7) / scale]);
        } else {
          c.lineCap = "round";
          c.setLineDash([]);
        }
        this._strokeFlatPolys(c, g.polys);
        c.strokeStyle = "#FFFFFF";
        c.lineWidth = (width + 2.2) / scale;
        c.stroke();
        c.strokeStyle = hexToRgba(color, alpha);
        c.lineWidth = width / scale;
        c.stroke();
      }
      c.setLineDash([]);
      c.lineCap = "round";
    }

    // 4. Selected line highlight
    if (selectedLineId != null && this.focus.detail) {
      const detail = this.focus.detail;
      const hue = regional ? DEEP_BLUE : TRACK_COLORS[detail.layer] || DEEP_BLUE;
      const g = (this.lods[2] || geom).get(selectedLineId);
      if (g) {
        if (detail.isUnopened) {
          c.lineCap = "butt";
          c.setLineDash([8 / scale, 7 / scale]);
        }
        this._strokeFlatPolys(c, g.polys);
        c.strokeStyle = "#FFFFFF";
        c.lineWidth = 6.0 / scale;
        c.stroke();
        c.strokeStyle = hue;
        c.lineWidth = 3.5 / scale;
        c.stroke();
        c.setLineDash([]);
        c.lineCap = "round";
      }
    }

    // 5. Preview / Heatmap / Footprint
    if (this.preview) {
      c.beginPath();
      for (const group of this.preview.polylines) {
        for (const poly of group) {
          if (poly.length < 2) continue;
          c.moveTo(poly[0][0], poly[0][1]);
          for (let i = 1; i < poly.length; i += 1) c.lineTo(poly[i][0], poly[i][1]);
        }
      }
      c.strokeStyle = hexToRgba(this.preview.color, 0.22);
      c.lineWidth = 11.5 / scale;
      c.stroke();
      c.strokeStyle = "#FFFFFF";
      c.lineWidth = 7.4 / scale;
      c.stroke();
      c.strokeStyle = this.preview.color;
      c.lineWidth = 4.6 / scale;
      c.stroke();
    } else if (isHeat) {
      this._drawHeatmap(c, visible, scale);
    } else {
      this._drawFootprint(c, scale, lod, regional, selectedLineId);
    }

    c.restore();

    this.hits = [];
    this._drawLabels(c, visible, regional, scale, selectedLineId, isHeat);

    this.bufCam = {
      anchor: { x: this.anchor.x, y: this.anchor.y },
      scale: this.scale,
      bearing: this.bearing,
      clip: { ...cl },
    };
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.drawImage(this.buffer, 0, 0);
    this._scheduleOverview();
  }

  _drawHeatmap(c, visible, scale) {
    const colors = this.heatmap.colors;
    const byBand = [[], [], [], [], []];
    for (const seg of this.heatmap.sections) {
      if (!this.tracks.has(seg.kind) || !boundsIntersect(seg.bounds, visible)) continue;
      byBand[seg.band].push(seg);
    }
    c.setLineDash([]);
    for (let pass = 0; pass <= 2; pass += 1) {
      for (let i = 0; i < 5; i += 1) {
        if (!byBand[i].length) continue;
        if (pass === 0 && i < 3) continue;
        const width = (scale < 0.26 ? 3.1 : 4.0) + i * 0.55;
        c.beginPath();
        for (const seg of byBand[i]) {
          for (const poly of seg.polylines) {
            if (poly.length < 2) continue;
            c.moveTo(poly[0][0], poly[0][1]);
            for (let k = 1; k < poly.length; k += 1) c.lineTo(poly[k][0], poly[k][1]);
          }
        }
        c.strokeStyle = pass === 0 ? hexToRgba(colors[i], 0.22) : pass === 1 ? "#FFFFFF" : colors[i];
        c.lineWidth = (width + (pass === 0 ? 9 : pass === 1 ? 2.8 : 0)) / scale;
        c.stroke();
      }
    }
  }

  _drawFootprint(c, scale, lod, regional, selectedLineId) {
    let pieces = this.footprintPieces;
    if (this.focus && this.focus.type === "trip" && !this.preview) {
      const tripPolys = this.focus.polylines || [];
      if (!tripPolys.length) return;
      c.beginPath();
      for (const poly of tripPolys) {
        if (poly.length < 2) continue;
        c.moveTo(poly[0][0], poly[0][1]);
        for (let i = 1; i < poly.length; i += 1) c.lineTo(poly[i][0], poly[i][1]);
      }
      const w = lod === 0 ? 3.8 : 4.8;
      c.setLineDash([]);
      c.strokeStyle = hexToRgba(RIDDEN_COLOR, 0.16);
      c.lineWidth = (w + 7) / scale;
      c.stroke();
      c.strokeStyle = "#FFFFFF";
      c.lineWidth = (w + 3) / scale;
      c.stroke();
      c.strokeStyle = RIDDEN_COLOR;
      c.lineWidth = w / scale;
      c.stroke();
      return;
    }
    if (!pieces.length) return;
    if (regional && this.focus && this.focus.type === "airportLink") return;
    c.beginPath();
    let count = 0;
    for (const p of pieces) {
      if (regional && !GD_NAMES_SET.has(p.name)) continue;
      if (!regional && !this.tracks.has(p.kind)) continue;
      if (selectedLineId != null) {
        const selLine = this.lineById.get(selectedLineId);
        if (selLine && selLine.name !== p.name) continue;
      }
      for (const poly of p.paths) {
        if (poly.length < 2) continue;
        count += 1;
        c.moveTo(poly[0][0], poly[0][1]);
        for (let i = 1; i < poly.length; i += 1) c.lineTo(poly[i][0], poly[i][1]);
      }
    }
    if (!count) return;
    const w = regional ? 4.6 : lod === 0 ? 3.6 : 4.8;
    c.setLineDash([]);
    c.strokeStyle = hexToRgba(RIDDEN_COLOR, 0.16);
    c.lineWidth = (w + 7) / scale;
    c.stroke();
    c.strokeStyle = "#FFFFFF";
    c.lineWidth = (w + 3) / scale;
    c.stroke();
    c.strokeStyle = RIDDEN_COLOR;
    c.lineWidth = w / scale;
    c.stroke();
  }

  _drawLabels(c, visible, regional, scale, selectedLineId, isHeat) {
    const cl = this.clip;
    const occupied = [
      [this.width - 68, this.height - 250, this.width, this.height],
      [cl.x, 0, this.width, cl.y + 8],
    ];
    const intersectsAny = (r) => occupied.some((o) => !(r[2] < o[0] || o[2] < r[0] || r[3] < o[1] || o[3] < r[1]));
    const inClip = (r) => r[0] >= cl.x + 4 && r[1] >= cl.y + 4 && r[2] <= cl.x + cl.w - 4 && r[3] <= cl.y + cl.h - 4;
    const drawHaloText = (text, x, y, font, fill = INK_COLOR) => {
      c.font = font;
      c.textBaseline = "top";
      c.lineWidth = 3.6;
      c.strokeStyle = "rgba(255,255,255,0.95)";
      c.lineJoin = "round";
      c.strokeText(text, x, y);
      c.fillStyle = fill;
      c.fillText(text, x, y);
    };

    const seen = new Set();
    const drawFocusBadge = (name, x, y, color = DEEP_BLUE) => {
      const [sx, sy] = this.worldToScreen(x, y);
      if (sx < cl.x - 10 || sx > cl.x + cl.w + 10 || sy < -10 || sy > this.height + 10) return;
      c.beginPath();
      c.arc(sx, sy, 12, 0, Math.PI * 2);
      c.fillStyle = hexToRgba(color, 0.18);
      c.fill();
      c.beginPath();
      c.arc(sx, sy, 7, 0, Math.PI * 2);
      c.fillStyle = "#FFFFFF";
      c.fill();
      c.beginPath();
      c.arc(sx, sy, 4.8, 0, Math.PI * 2);
      c.fillStyle = color;
      c.fill();

      c.font = LABEL_FONT(700, 12.5);
      const tw = c.measureText(name).width;
      const w = tw + 16, h = 24;
      const bx = Math.max(cl.x + 6, Math.min(cl.x + cl.w - w - 6, sx - w / 2));
      const by = Math.max(cl.y + 4, sy - 35);
      const box = [bx, by, bx + w, by + h];
      if (!intersectsAny(box)) {
        c.fillStyle = color;
        c.beginPath();
        c.roundRect(bx, by, w, h, 9);
        c.fill();
        c.fillStyle = "#FFFFFF";
        c.textBaseline = "middle";
        c.fillText(name, bx + 8, by + h / 2 + 0.5);
        occupied.push([bx - 3, by - 3, bx + w + 3, by + h + 3]);
      }
      occupied.push([sx - 10, sy - 10, sx + 10, sy + 10]);
      seen.add(`${x},${y}`);
    };

    if (this.focus && this.focus.type === "trip" && !this.preview) {
      for (const s of this.focus.stations || []) {
        if (s.role === "origin" || s.role === "destination") {
          drawFocusBadge(
            s.role === "origin" ? `起 · ${s.name}` : `终 · ${s.name}`,
            s.x,
            s.y,
            s.role === "origin" ? "#15366B" : RIDDEN_COLOR
          );
        }
      }
      for (const s of this.focus.stations || []) {
        if (s.role !== "via") continue;
        const [sx, sy] = this.worldToScreen(s.x, s.y);
        c.beginPath(); c.arc(sx, sy, 5, 0, Math.PI * 2); c.fillStyle = "#fff"; c.fill();
        c.beginPath(); c.arc(sx, sy, 3.2, 0, Math.PI * 2); c.fillStyle = RIDDEN_COLOR; c.fill();
        const f = LABEL_FONT(600, 11.5);
        c.font = f;
        const tw = c.measureText(s.name).width;
        const th = 14;
        for (const [tx, ty] of [
          [sx + 8, sy - th / 2],
          [sx - 8 - tw, sy - th / 2],
          [sx - tw / 2, sy - th - 8],
          [sx - tw / 2, sy + 8],
        ]) {
          const box = [tx - 2, ty - 1, tx + tw + 2, ty + th + 1];
          if (inClip(box) && !intersectsAny(box)) {
            drawHaloText(s.name, tx, ty, f, INK_COLOR);
            occupied.push(box);
            break;
          }
        }
      }
      if (scale < 1.25) return;
    }

    if (this.focus && this.focus.type === "station") {
      drawFocusBadge(this.focus.station.name, this.focus.station.x, this.focus.station.y, DEEP_BLUE);
    }

    if (this.focus && this.focus.type === "airportLink") {
      for (const s of this.meta.airportStops || []) {
        const [sx, sy] = this.worldToScreen(s.x, s.y);
        c.beginPath(); c.arc(sx, sy, 6, 0, Math.PI * 2); c.fillStyle = "#fff"; c.fill();
        c.beginPath(); c.arc(sx, sy, 4.2, 0, Math.PI * 2); c.fillStyle = DEEP_BLUE; c.fill();
        drawHaloText(s.name, sx + 9, sy - 7, LABEL_FONT(700, 12.5), INK_COLOR);
      }
      return;
    }

    if (selectedLineId != null && this.focus.detail) {
      const detail = this.focus.detail;
      const tint = regional ? DEEP_BLUE : TRACK_COLORS[detail.layer] || INK_COLOR;
      const stops = [];
      const added = new Set();
      for (const sec of detail.sections || []) {
        for (const s of sec.stations || []) {
          if (!added.has(s.id)) {
            added.add(s.id);
            stops.push(s);
          }
        }
      }
      for (let i = 0; i < stops.length; i += 1) {
        const s = stops[i];
        const [sx, sy] = this.worldToScreen(s.x, s.y);
        if (sx < cl.x + 2 || sx > cl.x + cl.w - 2 || sy < cl.y + 2 || sy > cl.y + cl.h - 2) continue;
        const major = i === 0 || i === stops.length - 1 || this.focus.stopId === s.id;
        const r = major ? 5 : 3.4;
        c.beginPath(); c.arc(sx, sy, r + 1.5, 0, Math.PI * 2); c.fillStyle = "#fff"; c.fill();
        c.beginPath(); c.arc(sx, sy, r, 0, Math.PI * 2); c.fillStyle = tint; c.fill();
        this.hits.push({ rect: [sx - 10, sy - 10, sx + 10, sy + 10], target: { type: "station", station: this.stationById.get(s.id) || s } });
      }
      for (let i = 0; i < stops.length; i += 1) {
        const s = stops[i];
        const [sx, sy] = this.worldToScreen(s.x, s.y);
        if (sx < cl.x + 2 || sx > cl.x + cl.w - 2 || sy < cl.y + 2 || sy > cl.y + cl.h - 2) continue;
        const major = i === 0 || i === stops.length - 1 || this.focus.stopId === s.id;
        const f = major ? LABEL_FONT(700, 12.5) : LABEL_FONT(600, 11.5);
        c.font = f;
        const tw = c.measureText(s.name).width;
        const th = 14;
        for (const [tx, ty] of [
          [sx + 9, sy - th / 2],
          [sx - 9 - tw, sy - th / 2],
          [sx - tw / 2, sy - th - 9],
          [sx - tw / 2, sy + 9],
        ]) {
          const box = [tx - 2, ty - 1, tx + tw + 2, ty + th + 1];
          if (inClip(box) && !intersectsAny(box)) {
            drawHaloText(s.name, tx, ty, f, INK_COLOR);
            occupied.push(box);
            this.hits.push({ rect: box, target: { type: "station", station: this.stationById.get(s.id) || s } });
            break;
          }
        }
      }
      return;
    }

    if (regional) {
      const targetLines = this.showFuture ? [...this.meta.gdLineIDs, ...this.meta.gdFutureIDs] : this.meta.gdLineIDs;
      const list = this.meta.stations.filter(
        (s) => s.lines.some((lid) => targetLines.includes(lid)) || (this.meta.airportStops || []).some((ap) => ap.id === s.id)
      );
      list.sort((a, b) => {
        const ia = GD_PRIORITY.indexOf(a.name);
        const ib = GD_PRIORITY.indexOf(b.name);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      for (const s of list) {
        const [sx, sy] = this.worldToScreen(s.x, s.y);
        if (sx < cl.x + 2 || sx > cl.x + cl.w - 2 || sy < cl.y + 2 || sy > cl.y + cl.h - 2) continue;
        const prom = GD_PRIORITY.includes(s.name);
        const r = prom ? (scale < 2 ? 3.2 : 4) : scale > 3 ? 2.8 : 2;
        c.beginPath(); c.arc(sx, sy, r + 1, 0, Math.PI * 2); c.fillStyle = "#fff"; c.fill();
        c.beginPath(); c.arc(sx, sy, r, 0, Math.PI * 2); c.fillStyle = s.isPlanned ? "#446BBA" : DEEP_BLUE; c.fill();
        this.hits.push({ rect: [sx - 9, sy - 9, sx + 9, sy + 9], target: { type: "station", station: s } });
      }
      for (const s of list) {
        const prom = GD_PRIORITY.includes(s.name);
        if (!prom && scale < 2.7) continue;
        const [sx, sy] = this.worldToScreen(s.x, s.y);
        if (sx < cl.x + 2 || sx > cl.x + cl.w - 2 || sy < cl.y + 2 || sy > cl.y + cl.h - 2) continue;
        const f = prom ? LABEL_FONT(700, 12) : LABEL_FONT(500, 11);
        c.font = f;
        const tw = c.measureText(s.name).width;
        const th = 13;
        for (const [tx, ty] of [
          [sx + 7, sy - th / 2],
          [sx - 7 - tw, sy - th / 2],
          [sx - tw / 2, sy + 7],
          [sx - tw / 2, sy - th - 7],
        ]) {
          const box = [tx - 2, ty - 2, tx + tw + 2, ty + th + 2];
          if (inClip(box) && !intersectsAny(box)) {
            drawHaloText(s.name, tx, ty, f, s.isPlanned ? "#2E5297" : INK_COLOR);
            occupied.push(box);
            this.hits.push({ rect: box, target: { type: "station", station: s } });
            break;
          }
        }
      }
      return;
    }

    const threshold = scale < 0.14 ? 42 : scale < 0.24 ? 72 : scale < 0.45 ? 140 : 1000;
    for (const s of this.meta.stations) {
      if (s.rank >= threshold) break;
      if (s.isPlanned && (!this.showFuture || scale < 4 || !this.tracks.has(2))) continue;
      if (this.tracks.size < 3 && !s.lines.some((lid) => {
        const l = this.lineById.get(lid);
        return l && this.tracks.has(l.layer);
      })) continue;
      if (s.x < visible[0] || s.x > visible[2] || s.y < visible[1] || s.y > visible[3]) continue;
      if (seen.has(`${s.x},${s.y}`)) continue;
      const [sx, sy] = this.worldToScreen(s.x, s.y);
      const priority = s.rank < 15 || (s.rank < 32 && scale > 0.19);
      const f = priority ? LABEL_FONT(700, 12.5) : s.rank < 150 ? LABEL_FONT(600, 11.5) : LABEL_FONT(500, 11);
      c.font = f;
      const label = s.isPlanned ? `${s.name} · 未开通` : s.name;
      const tw = c.measureText(label).width;
      const th = 14;
      let tx = sx + 5;
      const ty = sy - th / 2;
      let box = [tx, ty, tx + tw, ty + th];
      if (!inClip(box) || intersectsAny(box)) {
        tx = sx - 5 - tw;
        box = [tx, ty, tx + tw, ty + th];
      }
      const pad = priority || scale >= 1.4 ? 2 : 7;
      if (!inClip(box) || intersectsAny([box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad])) continue;
      occupied.push([box[0] - 3, box[1] - 2, box[2] + 3, box[3] + 2]);
      c.beginPath(); c.arc(sx, sy, 4, 0, Math.PI * 2); c.fillStyle = "#fff"; c.fill();
      c.beginPath(); c.arc(sx, sy, 2.7, 0, Math.PI * 2); c.fillStyle = isHeat ? "#334155" : INK_COLOR; c.fill();
      drawHaloText(label, tx, ty, f, INK_COLOR);
      this.hits.push({ rect: [box[0] - 5, box[1] - 4, box[2] + 5, box[3] + 4], target: { type: "station", station: s } });
    }
  }

  hitTestAt(sx, sy) {
    if (!this.meta) return null;
    if (this.heatMode && this.tab === "history" && this.heatmap && !this.preview) {
      const [wx, wy] = this.screenToWorld(sx, sy);
      const radius = 16 / this.scale;
      const found = [];
      for (const seg of this.heatmap.sections) {
        if (!this.tracks.has(seg.kind)) continue;
        const b = seg.bounds;
        if (wx < b[0] - radius || wx > b[2] + radius || wy < b[1] - radius || wy > b[3] + radius) continue;
        let best = Infinity;
        for (const poly of seg.polylines) {
          for (let i = 1; i < poly.length; i += 1) {
            const d = distToSegment(wx, wy, poly[i - 1][0], poly[i - 1][1], poly[i][0], poly[i][1]);
            if (d < best) best = d;
          }
        }
        if (best <= radius) found.push({ id: seg.id, dist: best });
      }
      if (found.length) {
        found.sort((a, b) => a.dist - b.dist);
        return { type: "heat", keys: found.map((x) => x.id) };
      }
      return null;
    }

    for (let i = this.hits.length - 1; i >= 0; i -= 1) {
      const h = this.hits[i];
      if (sx >= h.rect[0] && sx <= h.rect[2] && sy >= h.rect[1] && sy <= h.rect[3]) {
        return h.target;
      }
    }

    const [wx, wy] = this.screenToWorld(sx, sy);
    const tol = 11 / this.scale;
    const geom = this.lods[this.detailLod];
    if (!geom) return null;
    const candidateIds = this.regional
      ? [...(this.showFuture ? this.meta.gdFutureIDs : []), ...this.meta.gdLineIDs].reverse()
      : this.meta.lines.filter((l) => this.tracks.has(l.layer) && (!l.isUnopened || this.showFuture)).map((l) => l.id).reverse();

    for (const id of candidateIds) {
      const l = this.lineById.get(id);
      if (!l || !l.name) continue;
      const g = geom.get(id);
      if (!g || !g.bounds) continue;
      const b = g.bounds;
      if (wx < b[0] - tol || wx > b[2] + tol || wy < b[1] - tol || wy > b[3] + tol) continue;
      for (const arr of g.polys) {
        for (let k = 2; k < arr.length; k += 2) {
          if (distToSegment(wx, wy, arr[k - 2], arr[k - 1], arr[k], arr[k + 1]) <= tol) {
            return { type: "line", id, line: l };
          }
        }
      }
    }
    return null;
  }

  bindEvents() {
    window.addEventListener("resize", () => this.resize());

    const getLocal = (e) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const getPinchState = () => {
      const pts = Array.from(this.activePointers.values());
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      return {
        dist: Math.max(8, Math.hypot(dx, dy)),
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
      };
    };

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      this.stopAnimations();
      const pt = getLocal(e);
      this.activePointers.set(e.pointerId, pt);
      this.canvas.setPointerCapture(e.pointerId);

      if (this.activePointers.size === 2) {
        this.pinchPrev = getPinchState();
        this.dragState = null;
        this.movedDuringDrag = true;
        return;
      }
      if (this.activePointers.size === 1) {
        this.dragState = pt;
        this.dragSamples = [{ x: pt.x, y: pt.y, t: performance.now() }];
        this.movedDuringDrag = false;
        this.canvas.classList.add("dragging");
      }
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.activePointers.has(e.pointerId)) {
        if (e.pointerType === "mouse") {
          const pt = getLocal(e);
          this.canvas.classList.toggle("hovering", Boolean(this.hitTestAt(pt.x, pt.y)));
        }
        return;
      }
      const pt = getLocal(e);
      this.activePointers.set(e.pointerId, pt);

      if (this.activePointers.size === 2) {
        const cur = getPinchState();
        if (this.pinchPrev) {
          const factor = cur.dist / this.pinchPrev.dist;
          this.zoomBy(factor, this.pinchPrev.midX, this.pinchPrev.midY);
          const dx = cur.midX - this.pinchPrev.midX;
          const dy = cur.midY - this.pinchPrev.midY;
          const cos = Math.cos(-this.bearing), sin = Math.sin(-this.bearing);
          this.anchor.x -= (dx * cos - dy * sin) / this.scale;
          this.anchor.y -= (dx * sin + dy * cos) / this.scale;
          this.clampCamera();
          this.requestRender(true);
        }
        this.pinchPrev = cur;
        return;
      }

      if (!this.dragState) return;
      const dx = pt.x - this.dragState.x;
      const dy = pt.y - this.dragState.y;
      if (Math.hypot(dx, dy) > 4) this.movedDuringDrag = true;
      this.dragState = pt;
      const now = performance.now();
      this.dragSamples.push({ x: pt.x, y: pt.y, t: now });
      while (this.dragSamples.length > 6 && now - this.dragSamples[0].t > 90) {
        this.dragSamples.shift();
      }
      const cos = Math.cos(-this.bearing), sin = Math.sin(-this.bearing);
      this.anchor.x -= (dx * cos - dy * sin) / this.scale;
      this.anchor.y -= (dx * sin + dy * cos) / this.scale;
      this.clampCamera();
      this.requestRender(true);
    });

    const endPointer = (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      const pt = getLocal(e);
      this.activePointers.delete(e.pointerId);

      if (this.activePointers.size < 2) {
        this.pinchPrev = null;
      }
      if (this.activePointers.size === 1) {
        const remaining = Array.from(this.activePointers.values())[0];
        this.dragState = remaining;
        this.dragSamples = [];
        return;
      }
      if (this.activePointers.size > 0) return;

      const wasTap = !this.movedDuringDrag;
      const samples = this.dragSamples;
      this.dragState = null;
      this.dragSamples = [];
      this.canvas.classList.remove("dragging");

      if (wasTap) {
        const now = performance.now();
        if (now - this.lastTapTime < 280 && Math.hypot(pt.x - this.lastTapPos.x, pt.y - this.lastTapPos.y) < 30) {
          this.lastTapTime = 0;
          this.zoomByAnimated(2, pt.x, pt.y);
          return;
        }
        this.lastTapTime = now;
        this.lastTapPos = pt;
        const hit = this.hitTestAt(pt.x, pt.y);
        if (hit && this.cb.onHit) this.cb.onHit(hit);
        else if (!hit && this.cb.onEmptyClick) this.cb.onEmptyClick();
        return;
      }

      if (!this.reduceMotion && samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = Math.max(8, last.t - first.t);
        let vx = (last.x - first.x) / dt;
        let vy = (last.y - first.y) / dt;
        const speed = Math.hypot(vx, vy);
        if (speed > 0.25) {
          const cap = 2.4;
          if (speed > cap) {
            vx = (vx / speed) * cap;
            vy = (vy / speed) * cap;
          }
          let prevT = performance.now();
          this.isMoving = true;
          const glide = (now) => {
            const stepDt = Math.min(32, now - prevT);
            prevT = now;
            const decay = Math.pow(0.90, stepDt / 16.67);
            vx *= decay;
            vy *= decay;
            const cos = Math.cos(-this.bearing), sin = Math.sin(-this.bearing);
            this.anchor.x -= ((vx * stepDt) * cos - (vy * stepDt) * sin) / this.scale;
            this.anchor.y -= ((vx * stepDt) * sin + (vy * stepDt) * cos) / this.scale;
            this.clampCamera();
            this.blitCached();
            if (Math.hypot(vx, vy) > 0.04) {
              this.inertiaRaf = requestAnimationFrame(glide);
            } else {
              this.inertiaRaf = null;
              this.isMoving = false;
              this.scheduleFullPaint();
            }
          };
          this.inertiaRaf = requestAnimationFrame(glide);
          return;
        }
      }
      this.requestRender(false);
    };

    this.canvas.addEventListener("pointerup", endPointer);
    this.canvas.addEventListener("pointercancel", endPointer);

    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.stopAnimations();
      const pt = getLocal(e);
      this.zoomBy(e.deltaY < 0 ? 1.18 : 1 / 1.18, pt.x, pt.y);
      this.requestRender(true);
    }, { passive: false });
  }
}
