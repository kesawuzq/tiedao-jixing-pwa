/**
 * Main orchestrator for 《铁道纪行》 standalone offline PWA.
 */

import { RailTime } from "./models.js";
import { TicketStore } from "./storage.js";
import { RoutingEngine } from "./routing_engine.js";
import { TimetableEngine } from "./timetable_engine.js";
import { RailMapRenderer } from "./map_renderer.js";
import {
  SheetManager,
  renderBottomBar,
  renderGuangdongIndexHtml,
  renderMapTools,
  showToast,
} from "./ui/shell.js";
import { openTicketDetailSheet, renderWallet } from "./ui/wallet.js";
import { openJourneyEditorSheet } from "./ui/editor.js";
import { openTrainFinderSheet } from "./ui/train_finder.js";
import {
  openFinderSheet,
  openHeatListSheet,
  openLineStationsSheet,
  openStationLinesSheet,
  openStatsSheet,
} from "./ui/heatmap_stats.js";
import { openSettingsSheet } from "./ui/settings.js";
import { openScannerSheet } from "./ui/scanner.js";

class TiedaoApp {
  constructor() {
    this.root = document.getElementById("app");
    this.canvas = document.getElementById("map-canvas");
    this.loadingEl = document.getElementById("map-loading");
    this.sidebarEl = document.getElementById("ipad-sidebar");
    this.toolsEl = document.getElementById("map-tools");
    this.walletPageEl = document.getElementById("wallet-page");
    this.bottomBarEl = document.getElementById("bottom-bar");

    this.sheets = new SheetManager(document.getElementById("sheet-host"));
    this.store = null;
    this.meta = null;
    this.routing = null;
    this.timetable = null;
    this.items = [];

    this.page = "map"; // map | guangdong | history | wallet
    this.isWide = false;
    this.tracks = new Set([0, 1, 2]);
    this.showFuture = true;
    this.heatEnabled = false;
    this.focus = null;
    this.walletSearch = "";
    this.walletYear = "";

    this.map = new RailMapRenderer(this.canvas, {
      onHit: (hit) => this.handleMapHit(hit),
      onEmptyClick: () => {
        if (this.focus && this.focus.type !== "history") {
          this.focus = null;
          this.map.focus = null;
          this.map.requestRender(false);
          this.refreshTools();
        }
      },
    });
  }

  async init() {
    this.syncLayoutMode();
    window.addEventListener("resize", () => this.syncLayoutMode());
    this.refreshAll();

    try {
      this.store = await TicketStore.openBrowser();
      this.items = await this.store.list();
      this.timetable = new TimetableEngine({ baseUrl: "./data/timetable", storage: this.store });

      // Stage A: Immediate first paint (meta.json + geom-0.bin)
      const [metaRes, g0Res] = await Promise.all([
        fetch("./data/meta.json"),
        fetch("./data/geom-0.bin"),
      ]);
      this.meta = await metaRes.json();
      const g0Buf = await g0Res.arrayBuffer();
      this.map.setMeta(this.meta);
      this.map.setLod(0, g0Buf);
      this.map.loadRelief("./assets/relief.webp");
      this.loadingEl.classList.add("hidden");
      this.refreshAll();

      // Stage B: Routing engine + progressive detail LODs
      const [routingRes, rGeomRes] = await Promise.all([
        fetch("./data/routing.json"),
        fetch("./data/routing-geom.bin"),
      ]);
      const routingData = await routingRes.json();
      const rGeomBuf = await rGeomRes.arrayBuffer();
      this.routing = new RoutingEngine(this.meta, routingData, rGeomBuf);
      this._rebuildGroupedFootprints();
      if (this.heatEnabled) this.map.heatmap = this.routing.buildHeatmap(this.items);
      this.map.requestRender(false);
      this.refreshAll();

      // Background progressive LOD 1 & 2
      fetch("./data/geom-1.bin").then((r) => r.arrayBuffer()).then((buf) => this.map.setLod(1, buf)).catch(() => {});
      fetch("./data/geom-2.bin").then((r) => r.arrayBuffer()).then((buf) => this.map.setLod(2, buf)).catch(() => {});

      this.registerServiceWorker();
    } catch (err) {
      this.loadingEl.textContent = `加载失败：${err.message || err}`;
      console.error(err);
    }
  }

  syncLayoutMode() {
    const wide = window.innerWidth >= 880 && window.innerWidth > window.innerHeight;
    const changed = wide !== this.isWide;
    this.isWide = wide;
    this.root.classList.toggle("is-wide", wide);
    if (wide && this.page === "wallet") {
      this.page = "map";
    }
    const sidebarW = wide ? Math.min(390, Math.max(320, window.innerWidth * 0.31)) + 32 : 0;
    this.map.setPadding(
      wide
        ? { top: 68, left: sidebarW, bottom: 72, right: 16 }
        : { top: 108, left: 0, bottom: 162, right: 0 }
    );
    if (changed) {
      this.refreshAll();
    }
  }

  _rebuildGroupedFootprints() {
    if (!this.routing) return;
    const byLine = new Map();
    const today = RailTime.todayStart();
    for (const j of this.items) {
      if (RailTime.startOfDay(j.travelDay) > today) continue;
      const track = this.routing.savedTrack(j);
      for (const p of track.pieces) {
        const key = `${p.kind}:${p.name}`;
        let entry = byLine.get(key);
        if (!entry) {
          entry = { kind: p.kind, name: p.name, paths: [] };
          byLine.set(key, entry);
        }
        if (p.pointsB64) {
          const bin = atob(p.pointsB64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          const dv = new DataView(bytes.buffer);
          let cur = null;
          for (let off = 0; off < bytes.length; off += 8) {
            const xEnc = dv.getInt32(off, true);
            const yEnc = dv.getInt32(off + 4, true);
            const pt = [(xEnc >> 1) / 100, yEnc / 100];
            if ((xEnc & 1) === 1 || off === 0) {
              if (cur?.length) entry.paths.push(cur);
              cur = [pt];
            } else if (cur) {
              cur.push(pt);
            }
          }
          if (cur?.length) entry.paths.push(cur);
        }
      }
    }
    this.map.footprintPieces = Array.from(byLine.values());
  }

  async reloadTickets() {
    this.items = await this.store.list();
    this._rebuildGroupedFootprints();
    if (this.heatEnabled && this.routing) {
      this.map.heatmap = this.routing.buildHeatmap(this.items);
    }
    this.map.requestRender(false);
    this.refreshAll();
  }

  async saveTicket(captured) {
    await this.store.upsert(captured);
    await this.reloadTickets();
  }

  async deleteTicket(id) {
    await this.store.delete(id);
    if (this.focus?.type === "trip" && this.focus.trip.id === id) {
      this.focus = null;
      this.map.focus = null;
    }
    await this.reloadTickets();
  }

  openPage(pageId) {
    if (this.isWide && pageId === "wallet") pageId = "map";
    this.page = pageId;
    this.map.tab = pageId;
    this.map.setPreview(null);
    if (pageId === "history") {
      this.focus = { type: "history" };
      this.map.heatMode = this.heatEnabled;
      if (this.heatEnabled && this.routing) this.map.heatmap = this.routing.buildHeatmap(this.items);
      this.map.focusHistory();
    } else if (pageId === "guangdong") {
      this.heatEnabled = false;
      this.map.heatMode = false;
      this.focus = null;
      this.map.focus = null;
      this.map.home(true);
    } else if (pageId === "map") {
      this.heatEnabled = false;
      this.map.heatMode = false;
      this.focus = null;
      this.map.focus = null;
      this.map.home(true);
    }
    this.refreshAll();
  }

  toggleHeat() {
    this.heatEnabled = !this.heatEnabled;
    this.map.heatMode = this.heatEnabled;
    if (this.heatEnabled && this.routing) {
      this.map.heatmap = this.routing.buildHeatmap(this.items);
    }
    this.map.requestRender(false);
    this.refreshTools();
  }

  handleMapHit(hit) {
    if (hit.type === "heat") {
      this.openHeatList(hit.keys);
    } else if (hit.type === "station" && hit.station) {
      this.focusStation(hit.station);
    } else if (hit.type === "line" && hit.id != null) {
      this.focusLineById(hit.id);
    }
  }

  focusStation(st) {
    if (this.page === "wallet") this.openPage("map");
    this.focus = { type: "station", station: st };
    this.map.focusStation(st);
    this.refreshTools();
  }

  focusLineById(lineId, stopId = null) {
    if (!this.routing) return;
    if (this.page === "wallet") this.openPage("map");
    const detail = this.routing.getLineDetail(lineId);
    if (!detail) return;
    this.focus = { type: "line", id: lineId, detail, stopId };
    this.map.focusLine(detail, stopId);
    this.refreshAll();
  }

  focusAirportLink() {
    if (this.page === "wallet") this.openPage("guangdong");
    this.focus = { type: "airportLink" };
    this.map.focusAirportLink();
    this.refreshTools();
  }

  focusTrip(trip) {
    if (this.page === "wallet" && !this.isWide) this.page = "map";
    const fp = this.routing ? this.routing.buildFootprints(this.items, trip.id) : null;
    this.focus = { type: "trip", trip };
    this.map.tab = "map";
    this.map.focusTrip(trip, fp);
    this.refreshAll();
  }

  refreshTools() {
    renderMapTools(this.toolsEl, this);
  }

  refreshWallet() {
    if (this.isWide) {
      if (this.page === "guangdong") {
        this.sidebarEl.innerHTML = renderGuangdongIndexHtml(this);
        this._wireGuangdongIndex(this.sidebarEl);
      } else {
        renderWallet(this.sidebarEl, this, true);
      }
    } else {
      renderWallet(this.walletPageEl, this, false);
    }
  }

  _wireGuangdongIndex(container) {
    container.querySelectorAll("[data-gd-lid]").forEach((b) => {
      b.addEventListener("click", () => {
        this.sheets.clear();
        this.focusLineById(Number(b.dataset.gdLid));
      });
    });
    container.querySelector('[data-gd-act="airport-link"]')?.addEventListener("click", () => {
      this.sheets.clear();
      this.focusAirportLink();
    });
    container.querySelector('[data-gd-act="back-map"]')?.addEventListener("click", () => this.openPage("map"));
    container.querySelector('[data-gd-act="settings"]')?.addEventListener("click", () => this.openSettings());
  }

  refreshAll() {
    const showPortraitWallet = !this.isWide && this.page === "wallet";
    this.sidebarEl.classList.toggle("hidden", !this.isWide);
    this.walletPageEl.classList.toggle("hidden", !showPortraitWallet);
    this.toolsEl.classList.toggle("hidden", showPortraitWallet);
    if (!this.isWide) renderBottomBar(this.bottomBarEl, this);
    this.refreshWallet();
    if (!showPortraitWallet) this.refreshTools();
  }

  openEditor(initial = {}, isEditing = false) {
    openJourneyEditorSheet(this, initial, isEditing);
  }

  openTicketDetail(trip) {
    openTicketDetailSheet(this, trip);
  }

  openTrainFinder(initialCode = "", onBringIn = null) {
    if (!this.timetable) {
      showToast("时刻引擎仍在初始化，请稍候");
      return;
    }
    openTrainFinderSheet(this, initialCode, onBringIn);
  }

  openFinder() {
    if (!this.routing) return;
    openFinderSheet(this);
  }

  openLineStationsSheet(lineId) {
    if (!this.routing) return;
    openLineStationsSheet(this, lineId);
  }

  openStationLinesSheet(st) {
    openStationLinesSheet(this, st);
  }

  openHeatList(keys = []) {
    if (!this.routing) return;
    openHeatListSheet(this, keys);
  }

  openStats() {
    if (!this.routing) return;
    openStatsSheet(this);
  }

  openSettings() {
    if (!this.store || !this.timetable) return;
    openSettingsSheet(this);
  }

  openGuangdongSheet() {
    this.sheets.push({
      title: "线路与车站",
      tall: true,
      html: `<div style="display:flex;flex-direction:column;gap:8px;height:100%">${renderGuangdongIndexHtml(this)}</div>`,
      onMount: ({ body }) => this._wireGuangdongIndex(body),
    });
  }

  openScanner() {
    openScannerSheet(this);
  }

  registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        const banner = document.getElementById("sw-update-banner");
        const btn = document.getElementById("btn-sw-reload");
        const showBanner = (worker) => {
          banner.classList.remove("hidden");
          btn.onclick = () => {
            worker.postMessage({ type: "SKIP_WAITING" });
          };
        };
        if (reg.waiting) showBanner(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener("statechange", () => {
            if (nw.state === "installed" && navigator.serviceWorker.controller) {
              showBanner(nw);
            }
          });
        });
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          window.location.reload();
        });
      })
      .catch(() => {});
  }
}

const app = new TiedaoApp();
window.__tiedaoApp = app;
app.init();
