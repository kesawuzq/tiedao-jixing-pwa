/**
 * Sharded offline timetable lookup engine for 《铁道纪行》 PWA.
 *
 * Reads prefix-bucketed JSON shards generated from RailJournal/Timetable.sqlite:
 * - Lazy-loads shards on demand (e.g. searching `K6` fetches only `shards/K6.json`)
 * - Caches loaded shards in memory and browser Cache Storage (`tj-timetable-v1`)
 * - Supports one-tap full offline pre-caching with progress callbacks
 * - Ports K841/K844 <-> K842/K843 bidirectional switch, 2014 Kaili K831/K834,
 *   Z170/Z167 2025 vs 2026 map comparison, 40-item revision timeline, and
 *   optional online RailLog stop fetching via `/api/raillog-stops`
 */

import {
  JournalError,
  RailTime,
  cleanStationName,
  normalizeTrainCode,
  prepareJourney,
  stationKey,
} from "./models.js";

const TIMETABLE_CACHE_NAME = "tj-timetable-v1";

export function bucketForCode(code) {
  const s = String(code || "").trim().toUpperCase();
  if (!s) return "OTHER";
  const ch = s[0];
  if ("GCDKTSVYZ".includes(ch)) {
    const d = s.length > 1 && /\d/.test(s[1]) ? s[1] : "_";
    return `${ch}${d}`;
  }
  if (/\d/.test(ch)) return `N${ch}`;
  return "OTHER";
}

export function isGuizhouCode(input) {
  const v = normalizeTrainCode(input);
  return (
    v === "K841" ||
    v === "K842" ||
    v === "K843" ||
    v === "K844" ||
    v === "K841/K844" ||
    v === "K844/K841" ||
    v === "K842/K843" ||
    v === "K843/K842"
  );
}

function sourceName(source) {
  return (
    {
      observed: "TrailSnap · 按日记录",
      daily: "GTFS · 开行计划",
      snapshot: "GTFS · 版本",
      archive: "12306 历史存档",
      special: "RailLog · 专项存档",
    }[source] || "RailLog · 历史目录"
  );
}

export function decodeRailLogPayload(payloadInput, number, version, origin, terminal) {
  const payload = typeof payloadInput === "string" ? JSON.parse(payloadInput) : payloadInput;
  if (payload?.version !== RailTime.dateLabel(version) || payload?.train_codes !== number) {
    throw new JournalError("存档车次、站序或时刻无法核准，未带入行程。");
  }
  const stops = payload.stops || [];
  if (stops.length < 2 || stops.length > 500) {
    throw new JournalError("存档车次停站数量异常。");
  }
  if (
    cleanStationName(stops[0]?.station_name) !== cleanStationName(origin) ||
    cleanStationName(stops[stops.length - 1]?.station_name) !== cleanStationName(terminal)
  ) {
    throw new JournalError("存档始发终到站与目录不一致。");
  }
  const table = [];
  for (let idx = 0; idx < stops.length; idx += 1) {
    const s = stops[idx];
    const diff = parseInt(s.arrive_day_diff ?? -1, 10);
    const name = cleanStationName(s.station_name);
    if (diff < 0 || diff > 12 || !name || s.anomaly) {
      throw new JournalError("存档站序存在异常。");
    }
    const parseClock = (val) => {
      const parts = String(val || "").split(":");
      if (parts.length !== 2) throw new JournalError("存档时刻格式异常。");
      const h = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (h < 0 || h > 23 || m < 0 || m > 59) throw new JournalError("存档时刻超出范围。");
      return diff * 1440 + h * 60 + m;
    };
    const a = parseClock(idx === 0 ? s.start_time : s.arrive_time);
    let b = parseClock(idx === stops.length - 1 ? s.arrive_time : s.start_time);
    if (b < a) b += 1440;
    if (table.length && a < table[table.length - 1][2]) throw new JournalError("存档时刻顺序有误。");
    if (idx === 0 && b >= 1440) throw new JournalError("始发时刻超出当日。");
    if (b - a >= 720) throw new JournalError("单站停靠时长异常。");
    const km = s.mileage != null ? Math.trunc(Number(s.mileage)) : null;
    table.push([name, a, b, km]);
  }
  if (table[table.length - 1][1] <= table[0][2]) {
    throw new JournalError("终到时刻早于始发时刻。");
  }
  return table;
}

function formatStop(s) {
  const name = cleanStationName(s[0]);
  const arr = s[1];
  const dep = s[2];
  const km = s.length > 3 ? s[3] : null;
  return {
    name,
    arrival: arr,
    departure: dep,
    arrivalText: RailTime.clock(arr % 1440),
    departureText: RailTime.clock(dep % 1440),
    dayDiff: Math.floor(arr / 1440),
    km,
  };
}

function makeRecord(row) {
  const stops = row.stops || [];
  const cal = row.calendar || [];
  const dated = cal.length > 0;
  const srcName = sourceName(row.source);
  const origin = cleanStationName(row.origin);
  const terminal = cleanStationName(row.terminal);
  return {
    id: `${row.row}-${row.version}`,
    row: row.row,
    number: row.number,
    origin,
    terminal,
    title: `${origin} → ${terminal}`,
    source: row.source,
    sourceName: srcName,
    version: row.version,
    versionLabel: RailTime.dateLabel(row.version),
    tag: `${srcName} ${RailTime.dateLabel(row.version)}`,
    dated,
    calendar: cal,
    calendarCount: cal.length,
    isKaili: row.number === "K831/K834" && row.version === 20141110,
    hasStops: stops.length > 0,
    stops: stops.map(formatStop),
  };
}

export class TimetableEngine {
  constructor({ baseUrl = "./data/timetable", fetchJson = null, storage = null } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetchJson = fetchJson || (async (relPath) => {
      const url = `${this.baseUrl}/${relPath}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
      return res.json();
    });
    this.storage = storage;
    this.manifest = null;
    this.revisions = null;
    this.calendars = null;
    this.special = null;
    this.overridesByNumber = null;
    this.shardCache = new Map();
    this.memoryStopCache = new Map();
  }

  async ensureMeta() {
    if (!this.manifest) {
      this.manifest = await this.fetchJson("manifest.json");
    }
    if (!this.revisions) {
      this.revisions = await this.fetchJson("revisions.json");
    }
    if (!this.special) {
      this.special = await this.fetchJson("special.json");
      this.overridesByNumber = new Map();
      for (const ov of this.special.overrides || []) {
        let list = this.overridesByNumber.get(ov.number);
        if (!list) {
          list = [];
          this.overridesByNumber.set(ov.number, list);
        }
        list.push(ov);
      }
    }
    if (!this.calendars) {
      this.calendars = await this.fetchJson("calendars.json");
    }
  }

  async getRevisions() {
    if (!this.revisions) this.revisions = await this.fetchJson("revisions.json");
    return this.revisions;
  }

  async getManifest() {
    if (!this.manifest) this.manifest = await this.fetchJson("manifest.json");
    return this.manifest;
  }

  async loadShard(bucket) {
    if (this.shardCache.has(bucket)) return this.shardCache.get(bucket);
    const meta = (await this.getManifest()).shards[bucket];
    if (!meta) return null;
    const data = await this.fetchJson(meta.file);
    this.shardCache.set(bucket, data);
    return data;
  }

  async _getCachedStops(number, version, origin, terminal) {
    const key = `${version}-${number.replace(/\//g, "_")}`;
    if (this.memoryStopCache.has(key)) return this.memoryStopCache.get(key);
    if (this.storage) {
      const saved = await this.storage.getRailLogCache(key);
      if (saved) {
        try {
          const decoded = decodeRailLogPayload(saved, number, version, origin, terminal);
          this.memoryStopCache.set(key, decoded);
          return decoded;
        } catch {
          // ignore stale/bad cache
        }
      }
    }
    return null;
  }

  async find(inputText) {
    const number = normalizeTrainCode(inputText);
    if (!number || number.length >= 50) return [];
    if (!/^[0-9A-Z/]+$/.test(number)) return [];
    await this.ensureMeta();

    const first = number.split("/", 1)[0];
    const wantParts = new Set(number.split("/"));
    const hasSlash = number.includes("/");
    const bucket = bucketForCode(first);
    const shard = await this.loadShard(bucket);
    if (!shard) return [];
    const rids = shard.aliases[first] || [];
    if (!rids.length) return [];

    const embedded = this.special.embeddedEditions || [];
    const rows = new Map();

    for (const rid of rids) {
      const run = shard.runs[String(rid)];
      if (!run) continue;
      const [n, origin, terminal, source, versStr, calId, localStops] = run;
      if (hasSlash) {
        const nParts = new Set(n.split("/"));
        if (nParts.size !== wantParts.size || [...wantParts].some((p) => !nParts.has(p))) continue;
      }
      const stamps = versStr ? versStr.split(",").filter(Boolean).map((x) => parseInt(x, 10)) : [];
      const cal = calId != null ? (this.calendars[String(calId)] || []) : [];
      const targets = cal.length ? stamps.slice(-1) : stamps;
      const ovList = source === "history" ? (this.overridesByNumber.get(n) || []) : [];

      for (const ver of targets) {
        const key = `${rid}-${ver}`;
        let curStops = localStops || [];
        if (source === "history") {
          const ed = embedded.find(
            (e) =>
              e.day === ver &&
              e.number === n &&
              cleanStationName(e.stops[0][0]) === origin &&
              cleanStationName(e.stops[e.stops.length - 1][0]) === terminal
          );
          if (ed) {
            curStops = ed.stops;
          } else {
            const ov = ovList.find((o) => o.version === ver && stamps.includes(o.version));
            if (ov?.payload) {
              try {
                curStops = decodeRailLogPayload(ov.payload, n, ver, origin, terminal);
              } catch {
                // ignore
              }
            } else {
              const cached = await this._getCachedStops(n, ver, origin, terminal);
              if (cached) curStops = cached;
              else if (rows.has(key)) continue;
            }
          }
        }
        rows.set(key, {
          row: rid,
          number: n,
          origin,
          terminal,
          source,
          version: ver,
          calendar: cal,
          stops: curStops,
        });
      }
    }

    const specials = new Set();
    for (const v of rows.values()) {
      if (v.source === "special") specials.add(`${v.number}/${v.version}`);
    }
    const filtered = Array.from(rows.values()).filter(
      (v) => v.source !== "history" || !specials.has(`${v.number}/${v.version}`)
    );
    filtered.sort((a, b) => (b.version !== a.version ? b.version - a.version : b.row - a.row));
    return filtered;
  }

  async lookup(inputText) {
    const value = normalizeTrainCode(inputText);
    if (!isGuizhouCode(value)) {
      return (await this.find(value)).map(makeRecord);
    }
    const rows = (await this.find("K841")).concat(await this.find("K842"));
    const outboundFirst = value.includes("K841") || value === "K844";
    rows.sort((a, b) => {
      if (b.version !== a.version) return b.version - a.version;
      if (outboundFirst) return a.number < b.number ? -1 : a.number > b.number ? 1 : 0;
      return b.number < a.number ? -1 : b.number > a.number ? 1 : 0;
    });
    return rows.map(makeRecord);
  }

  async searchWindow(inputText, { dateStr = "", precision = "全部", boarding = "" } = {}) {
    const records = await this.lookup(inputText);
    const ds = String(dateStr || "").trim();
    if (!ds || precision === "全部") {
      return { matched: records, nearby: [], all: records };
    }
    let first;
    let last;
    try {
      const dt = RailTime.parseYmd(ds);
      [first, last] = RailTime.travelWindowBounds(dt, precision);
    } catch {
      return { matched: records, nearby: [], all: records };
    }
    const firstMs = RailTime.fromDayKey(first);
    const lastMs = RailTime.fromDayKey(last);
    const bKey = stationKey(boarding);
    const matched = [];
    const nearby = [];

    for (const r of records) {
      if (r.dated) {
        const stops = r.stops || [];
        let ai = 0;
        if (bKey) {
          const idx = stops.slice(0, -1).findIndex((s) => s.name === bKey);
          if (idx >= 0) ai = idx;
        }
        const offset = stops[ai] ? Math.floor(stops[ai].departure / 1440) : 0;
        const oFirst = RailTime.dayKey(RailTime.addDays(-offset, firstMs));
        const oLast = RailTime.dayKey(RailTime.addDays(-offset, lastMs));
        const hitDays = r.calendar.filter((d) => oFirst <= d && d <= oLast);
        if (hitDays.length) {
          matched.push({ ...r, originDays: hitDays });
        } else {
          let minDist = Infinity;
          for (const d of r.calendar) {
            const dist = Math.abs(RailTime.daysBetween(RailTime.fromDayKey(d), d < oFirst ? firstMs : lastMs));
            if (dist < minDist) minDist = dist;
          }
          nearby.push({ dist: minDist, rec: { ...r, distanceDays: minDist } });
        }
      } else {
        const ver = r.version;
        if (first <= ver && ver <= last) {
          matched.push(r);
        } else {
          const dist = Math.abs(RailTime.daysBetween(RailTime.fromDayKey(ver), ver < first ? firstMs : lastMs));
          nearby.push({ dist, rec: { ...r, distanceDays: dist } });
        }
      }
    }
    nearby.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : b.rec.version - a.rec.version));
    return {
      matched,
      nearby: nearby.slice(0, 20).map((x) => x.rec),
      all: records,
    };
  }

  previewLeg(routingEngine, number, version, stops, fromIdx, toIdx, dated = false) {
    if (!(fromIdx >= 0 && fromIdx < toIdx && toIdx < stops.length)) {
      throw new JournalError("上、下车站顺序有误。");
    }
    const sub = stops.slice(fromIdx, toIdx + 1);
    const j = prepareJourney({
      train: number,
      origin: { name: sub[0].name },
      destination: { name: sub[sub.length - 1].name },
      via: sub.slice(1, -1).map((s) => ({ name: s.name })),
      travelDay: RailTime.fromDayKey(version),
      scheduleStamp: dated ? null : version,
    });
    const legs = routingEngine.legs(j);
    const edges = [];
    let matched = 0;
    for (const lg of legs) {
      if (lg.selected) {
        matched += 1;
        edges.push(...lg.selected.edges);
      }
    }
    const km = edges.reduce((s, e) => s + (routingEngine.distances.get(`${e.line}:${e.step}`) || 0), 0);
    return {
      matchedLegs: matched,
      totalLegs: legs.length,
      lineNames: edges.length ? routingEngine.lineNames(edges) : "",
      polylines: routingEngine.edgePolylines(edges),
      km: Math.round(km * 10) / 10,
    };
  }

  async z170Compare(routingEngine) {
    await this.ensureMeta();
    const editions = this.special.embeddedEditions || [];
    const out = [];
    for (const [targetDay, label] of [
      [20251219, "2025 年 12 月 19 日"],
      [20261225, "2026 年 12 月 25 日"],
    ]) {
      const ed = editions.find((e) => e.day === targetDay);
      if (!ed) continue;
      const stops = ed.stops;
      const j = prepareJourney({
        train: ed.number,
        origin: { name: stops[0][0] },
        destination: { name: stops[stops.length - 1][0] },
        via: stops.slice(1, -1).map((s) => ({ name: s[0] })),
        travelDay: RailTime.fromDayKey(targetDay),
        scheduleStamp: targetDay,
      });
      const legs = routingEngine.legs(j);
      const matched = legs.filter((lg) => lg.selected != null).length;
      const edges = legs.flatMap((lg) => (lg.selected ? lg.selected.edges : []));
      const firstDep = stops[0][2];
      const lastArr = stops[stops.length - 1][1];
      const durMin = lastArr - firstDep;
      const h = Math.floor(durMin / 60);
      const m = durMin % 60;
      const r = routingEngine.routeFor(j);
      out.push({
        day: targetDay,
        label,
        number: ed.number,
        origin: stops[0][0],
        terminal: stops[stops.length - 1][0],
        departureText: RailTime.clock(firstDep % 1440),
        arrivalText: RailTime.clock(lastArr % 1440),
        nights: Math.floor(lastArr / 1440) - Math.floor(firstDep / 1440),
        duration: `${h} 小时 ${m} 分`,
        mileage: stops[stops.length - 1][3],
        stopCount: stops.length,
        legCount: legs.length,
        matchedLegs: matched,
        stops: stops.map(formatStop),
        polylines: routingEngine.edgePolylines(edges),
        routeName: r ? r.profile.name : "",
        lineNames: routingEngine.lineNames(edges),
      });
    }
    return { versions: out };
  }

  async fetchRailLogStops(number, version, origin, terminal) {
    const cached = await this._getCachedStops(number, version, origin, terminal);
    if (cached) return cached.map(formatStop);
    const params = new URLSearchParams({
      trainNumber: number,
      version: RailTime.dateLabel(version),
    });
    const url = `/api/raillog-stops?${params.toString()}`;
    let payload;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new JournalError("当前环境暂不支持联网拉取历史停站，可按票面手填或部署到 Cloudflare Pages 后使用。");
      payload = await res.json();
    } catch (err) {
      if (err instanceof JournalError) throw err;
      throw new JournalError("暂时无法读取这版停站，请检查网络或按票面手填。");
    }
    const table = decodeRailLogPayload(payload, number, version, origin, terminal);
    const key = `${version}-${number.replace(/\//g, "_")}`;
    this.memoryStopCache.set(key, table);
    if (this.storage) {
      await this.storage.setRailLogCache(key, payload);
    }
    return table.map(formatStop);
  }

  async getOfflineCacheStatus() {
    const manifest = await this.getManifest();
    const total = manifest.shardCount;
    if (typeof caches === "undefined") {
      return { supported: false, cached: 0, total, totalBytes: manifest.totalBytes };
    }
    const cache = await caches.open(TIMETABLE_CACHE_NAME);
    const keys = await cache.keys();
    const shardUrls = new Set(keys.map((k) => new URL(k.url).pathname));
    let cached = 0;
    for (const info of Object.values(manifest.shards)) {
      const targetPath = new URL(`${this.baseUrl}/${info.file}`, location.href).pathname;
      if (shardUrls.has(targetPath)) cached += 1;
    }
    return { supported: true, cached, total, totalBytes: manifest.totalBytes };
  }

  async downloadAllShards(onProgress = null, signal = null) {
    if (typeof caches === "undefined") {
      throw new JournalError("当前浏览器不支持离线 Cache Storage。");
    }
    const manifest = await this.getManifest();
    const cache = await caches.open(TIMETABLE_CACHE_NAME);
    const extraFiles = ["manifest.json", "revisions.json", "calendars.json", "special.json"];
    const allFiles = [...extraFiles, ...Object.values(manifest.shards).map((s) => s.file)];
    let done = 0;
    const total = allFiles.length;
    const concurrency = 4;
    let idx = 0;
    const worker = async () => {
      while (idx < total) {
        if (signal?.aborted) throw new JournalError("已取消下载。");
        const cur = allFiles[idx];
        idx += 1;
        const url = `${this.baseUrl}/${cur}`;
        const existing = await cache.match(url);
        if (!existing) {
          const res = await fetch(url, { signal });
          if (!res.ok) throw new JournalError(`下载分片失败：${cur}`);
          await cache.put(url, res.clone());
        }
        done += 1;
        if (onProgress) onProgress(done, total, cur);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return { done, total };
  }
}
