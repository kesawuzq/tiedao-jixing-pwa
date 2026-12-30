/**
 * Pure-JS port of AtlasEngine (WindowsApp 1.1.0 + iOS 1.0 build 9 parity).
 *
 * Includes:
 * - Full physical switch graph + 74 nationwide ExtraJunctions passages / 142 precision junctions
 * - 29 verified 160-200 km/h mixed-traffic lines whitelist (MIXED_TRAFFIC_LINES)
 * - 17 verified historical renamed station aliases (STATION_ALIASES)
 * - Internal whitespace stripping via models.stationKey()
 * - Unmapped intermediate stop bridging in legs()
 * - Cross-line recommendation classification (recommended / review / missing)
 * - Checkpoints, segmented linkedRuns ("经接轨点可达"), Footprints, 5-tier RideHeat, TravelTotals
 */

import {
  RailTime,
  TRACK_LABELS,
  Track,
  cleanText,
  journeyFrozen,
  journeyRecordedKm,
  journeyRoutingKind,
  journeyStops,
  journeyTrackStamp,
  legPairKey,
  makePieceKey,
  makePieceLineKey,
  normalizeTrainCode,
  pieceEdgeKey,
  pieceLength,
  piecePolylines,
  prepareJourney,
  stationKey,
  encodePolylines,
  bytesToBase64,
} from "./models.js";

export const HEAT_COLORS = ["#819BFA", "#5956EE", "#6726BF", "#9C1BE5", "#E01CFA"];
export const HEAT_BANDS = ["1", "2–5", "6–10", "11–20", "21+"];

export function heatBand(n) {
  return n > 20 ? 4 : n > 10 ? 3 : n > 5 ? 2 : n > 1 ? 1 : 0;
}

function edgeKey(e) {
  return `${e.line}:${e.step}`;
}

function edgeTupleStr(edges) {
  return edges.map((e) => `${e.line}:${e.step}`).join(",");
}

function computeBounds(polylines) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;
  for (const poly of polylines) {
    for (const [px, py] of poly) {
      found = true;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  return found ? [minX, minY, maxX, maxY] : null;
}

function profileAccepts(profile, train) {
  const code = normalizeTrainCode(train);
  if (!code) return false;
  const parts = code.split("/");
  const want = new Set(profile.codes);
  if (parts.some((p) => want.has(p))) return true;
  if (profile.codes.some((c) => c === code)) return true;
  return false;
}

function routePortion(route, fromId, toId) {
  if (!route || !route.stationIds.length) return null;
  const a = route.stationIds.indexOf(fromId);
  if (a < 0) return null;
  const b = route.stationIds.indexOf(toId, a + 1);
  if (b < 0) return null;
  return route.edges.slice(a, b);
}

class MinHeap {
  constructor() {
    this.data = [];
  }
  get size() {
    return this.data.length;
  }
  push(dist, node) {
    const d = this.data;
    d.push([dist, node]);
    let i = d.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (d[p][0] <= d[i][0]) break;
      const tmp = d[p];
      d[p] = d[i];
      d[i] = tmp;
      i = p;
    }
  }
  pop() {
    const d = this.data;
    if (!d.length) return null;
    const top = d[0];
    const last = d.pop();
    if (d.length) {
      d[0] = last;
      let i = 0;
      const n = d.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < n && d[l][0] < d[m][0]) m = l;
        if (r < n && d[r][0] < d[m][0]) m = r;
        if (m === i) break;
        const tmp = d[m];
        d[m] = d[i];
        d[i] = tmp;
        i = m;
      }
    }
    return top;
  }
}

export function parseRoutingGeom(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  let off = 0;
  const count = dv.getUint32(off, true);
  off += 4;
  const map = new Map();
  for (let i = 0; i < count; i += 1) {
    const lineId = dv.getUint32(off, true);
    const step = dv.getUint32(off + 4, true);
    const polyCount = dv.getUint32(off + 8, true);
    off += 12;
    const polys = new Array(polyCount);
    for (let p = 0; p < polyCount; p += 1) {
      const ptCount = dv.getUint32(off, true);
      off += 4;
      const pts = new Array(ptCount);
      for (let k = 0; k < ptCount; k += 1) {
        const x = dv.getInt32(off, true) / 100;
        const y = dv.getInt32(off + 4, true) / 100;
        off += 8;
        pts[k] = [x, y];
      }
      polys[p] = pts;
    }
    map.set(`${lineId}:${step}`, polys);
  }
  return map;
}

export class RoutingEngine {
  constructor(meta, routingData, routingGeomBuffer) {
    this.meta = meta;
    this.version = routingData.version;
    this.networkBounds = routingData.networkBounds || meta.networkBounds;
    this.mixedTrafficLines = new Set(routingData.mixedTrafficLines || []);
    this.stationAliases = routingData.stationAliases || {};
    this.oldPins = routingData.oldPins || {};
    this.corridorAtlas = routingData.corridorAtlas || "";
    this.corridorRemove = routingData.corridorRemove || [];
    this.corridorStationNames = new Set(routingData.corridorStationNames || []);
    this.displayTitles = routingData.displayTitles || {};
    this.stats = routingData.stats || meta.stats;

    this.geomMap = parseRoutingGeom(routingGeomBuffer);

    // Stations
    this.stations = routingData.stations.map((row) => {
      const [id, name, telecode, rank, x, y, isJunctionNum] = row;
      const isJunction = isJunctionNum === 1;
      const dotIdx = isJunction ? name.indexOf("·") : -1;
      const routingName = dotIdx >= 0 ? name.slice(0, dotIdx) : name;
      const isPlanned = telecode === "" && !isJunction;
      return {
        id,
        name,
        telecode,
        rank,
        x,
        y,
        isJunction,
        isPlanned,
        routingName,
        title: isPlanned ? `${name} · 未开通` : telecode === "XQY" ? `${name} · 陕西` : name,
      };
    });

    // Features
    this.features = new Array(routingData.features.length);
    this.featureById = new Map();
    for (const f of routingData.features) {
      const obj = {
        id: f.id,
        layer: f.layer,
        kind: f.layer <= 2 ? f.layer : null,
        name: f.name,
        title: f.title,
        gdName: f.gdName || "",
        subname: f.subname || "",
        isUnopened: Boolean(f.isUnopened),
        accessOnly: Boolean(f.accessOnly),
        onDiagram: Boolean(f.onDiagram),
        gdExtra: Boolean(f.gdExtra),
        shenzhen: Boolean(f.shenzhen),
        shenzhenExtension: Boolean(f.shenzhenExtension),
        stopIds: f.stopIds || [],
        intervals: (f.iv || []).map((row, step) => ({
          fromId: row[0],
          toId: row[1],
          manualOnly: row[2] === 1,
          length: row[3],
          step,
        })),
      };
      this.features[f.id] = obj;
      this.featureById.set(f.id, obj);
    }

    this.mapLines = (routingData.mapLines || []).map((f) => ({
      ...f,
      kind: f.layer <= 2 ? f.layer : null,
      isUnopened: Boolean(f.isUnopened),
      accessOnly: Boolean(f.accessOnly),
      sections: (f.sections || []).map((s) => ({ ...s, isAccess: Boolean(s.isAccess) })),
    }));
    this.futureLines = this.features.filter((f) => f && f.isUnopened && f.name);

    // Station index (active passenger stations only)
    this.index = new Map();
    for (const s of this.stations) {
      if (!s.isPlanned && !s.isJunction) {
        let arr = this.index.get(s.name);
        if (!arr) {
          arr = [];
          this.index.set(s.name, arr);
        }
        arr.push(s);
      }
    }

    // Connections adjacency list
    this.connections = Array.from({ length: this.stations.length }, () => []);
    this.linesAt = Array.from({ length: this.stations.length }, () => []);
    this.edgesByName = new Map();
    this.distances = new Map();

    for (const f of this.features) {
      if (!f || f.kind == null) continue;
      if (!f.accessOnly) {
        for (const sid of f.stopIds) {
          this.linesAt[sid].push(f.id);
        }
      }
      if (!f.isUnopened) {
        for (let step = 0; step < f.intervals.length; step += 1) {
          const iv = f.intervals[step];
          const edge = { line: f.id, step };
          this.connections[iv.fromId].push(edge);
          this.connections[iv.toId].push(edge);
          const key = pieceEdgeKey(f.name, f.layer, this.stations[iv.fromId].name, this.stations[iv.toId].name);
          if (!this.edgesByName.has(key)) {
            this.edgesByName.set(key, edge);
          }
          this.distances.set(edgeKey(edge), Math.max(0.01, iv.length));
        }
      }
    }

    // Split edges for legacy tickets
    this.splitEdges = new Map();
    for (const [k, pairs] of Object.entries(routingData.splitEdges || {})) {
      this.splitEdges.set(
        k,
        pairs.map(([line, step]) => ({ line, step }))
      );
    }

    // Compiled profiles & routes
    this.corridorProfiles = [];
    this.routeProfiles = [];
    this.junctionProfiles = [];
    this.routes = new Map();
    for (const r of routingData.routes || []) {
      const prof = {
        group: r.group,
        key: r.key,
        name: r.name,
        title: r.title || null,
        codes: r.codes || [],
        first: r.first,
        last: r.last,
      };
      if (r.group === "corridor") this.corridorProfiles.push(prof);
      else if (r.group === "route") this.routeProfiles.push(prof);
      else if (r.group === "junction") this.junctionProfiles.push(prof);
      if (r.compiled) {
        this.routes.set(r.key, {
          profile: prof,
          stationIds: r.stationIds || [],
          edges: (r.edges || []).map(([line, step]) => ({ line, step })),
        });
      }
    }
  }

  displayName(name, layer) {
    return this.displayTitles[`${layer}:${name}`] || name;
  }

  featureTitle(f) {
    if (!f) return "";
    return f.title || this.displayName(f.name, f.layer);
  }

  featureMatches(f, q) {
    if (!q || !f) return false;
    const text = cleanText(q);
    if (f.name.includes(text) || f.title.includes(text)) return true;
    if (f.gdName && f.gdName.includes(text)) return true;
    if (f.subname && f.subname.includes(text)) return true;
    if (text === "广九线" && f.name === "广深线") return true;
    if (text === "广佛肇" && f.name === "广肇城际线") return true;
    if (text === "前黄段" && f.name === "穗深城际前皇段") return true;
    if (text === "深铁城际" && (f.shenzhen || f.shenzhenExtension)) return true;
    if (text === "怀衡线" && f.name === "怀衡线") return true;
    if (text === "娄邵新线" && f.name === "益湛线") return true;
    return false;
  }

  getLineDetail(lineId) {
    const d = this.meta?.lineDetails?.[String(lineId)];
    if (!d) return null;
    return {
      ...d,
      sections: (d.sections || []).map((sec) => ({
        ...sec,
        stations: (sec.ids || []).map((sid) => {
          const st = this.stations[sid];
          return st ? { id: st.id, name: st.name, telecode: st.telecode, isPlanned: st.isPlanned, x: st.x, y: st.y } : null;
        }).filter(Boolean),
      })),
    };
  }

  searchStations(text, limit = 30) {
    const q = stationKey(text);
    if (!q) return [];
    const seen = new Set();
    const found = [];
    const add = (st) => {
      if (!seen.has(st.id) && found.length < limit) {
        seen.add(st.id);
        found.push(this._stationDto(st));
      }
    };
    for (const st of this.index.get(q) || []) add(st);
    const aliasTarget = this.stationAliases[q];
    if (aliasTarget) {
      for (const st of this.index.get(aliasTarget) || []) add(st);
    }
    for (const [ak, av] of Object.entries(this.stationAliases)) {
      if (found.length >= limit) break;
      if (ak !== q && ak.startsWith(q)) {
        for (const st of this.index.get(av) || []) add(st);
      }
    }
    for (const s of this.stations) {
      if (found.length >= limit) break;
      if (!s.isPlanned && !s.isJunction && s.name !== q && s.name.startsWith(q)) add(s);
    }
    if (found.length < limit) {
      for (const s of this.stations) {
        if (found.length >= limit) break;
        if (!s.isPlanned && !s.isJunction && !s.name.startsWith(q) && s.name.includes(q)) add(s);
      }
    }
    return found;
  }

  _stationDto(st) {
    return {
      id: st.id,
      name: st.name,
      title: st.title,
      telecode: st.telecode,
      rank: st.rank,
      x: st.x,
      y: st.y,
      isPlanned: st.isPlanned,
      lines: (this.linesAt[st.id] || []).map((lid) => this.featureTitle(this.features[lid])),
    };
  }

  searchLines(text) {
    const q = cleanText(text);
    if (q === "未开通" || q === "在建" || q === "新线") {
      return this.mapLines.filter((f) => f.isUnopened && f.name);
    }
    if (!q) {
      const defaults = ["穗深城际机前段", "穗深城际线", "京沪高速线", "京津城际线", "青藏线", "京广线"];
      return defaults
        .map((n) => this.mapLines.find((f) => f.name === n))
        .filter(Boolean);
    }
    const matches = this.mapLines.filter((f) => f.name && this.featureMatches(f, q));
    matches.sort((a, b) => {
      const sa = a.stopIds.length ? 0 : 1;
      const sb = b.stopIds.length ? 0 : 1;
      if (sa !== sb) return sa - sb;
      const ea = a.name === q ? 0 : 1;
      const eb = b.name === q ? 0 : 1;
      if (ea !== eb) return ea - eb;
      if (a.name.length !== b.name.length) return a.name.length - b.name.length;
      return b.stopIds.length - a.stopIds.length;
    });
    return matches.slice(0, 40);
  }

  canonicalStationKey(key) {
    if (this.index.has(key)) return key;
    const target = this.stationAliases[key];
    if (target && this.index.has(target)) return target;
    return key;
  }

  _samePin(a, b) {
    return a && b && a[0] === b[0] && a[1] === b[1];
  }

  resolve(stop) {
    const rawKey = stationKey(stop?.name);
    const k = this.canonicalStationKey(rawKey);
    const pin = stop?.pin || null;
    if (pin && !this._samePin(this.oldPins[rawKey], pin) && !this._samePin(this.oldPins[k], pin)) {
      const hits = this.index.get(k) || [];
      const found = hits.find((s) => s.x === pin[0] && s.y === pin[1]);
      return found ? [found.x, found.y] : null;
    }
    const results = this.index.get(k) || [];
    return results.length === 1 ? [results[0].x, results[0].y] : null;
  }

  nodeId(stop) {
    const pt = this.resolve(stop);
    if (!pt) return null;
    const k = this.canonicalStationKey(stationKey(stop?.name));
    const hits = this.index.get(k) || [];
    const found = hits.find((s) => s.x === pt[0] && s.y === pt[1]);
    return found ? found.id : null;
  }

  corridorVersion(trip) {
    if (trip.scheduleStamp != null || trip.serviceOriginDay != null) {
      const day = trip.scheduleStamp != null ? trip.scheduleStamp : trip.serviceOriginDay;
      return this.corridorProfiles.find((p) => profileAccepts(p, trip.train) && p.first <= day && day <= p.last) || null;
    }
    const [first, last] = RailTime.travelWindowBounds(trip.travelDay, trip.precision);
    return this.corridorProfiles.find((p) => profileAccepts(p, trip.train) && p.first <= last && first <= p.last) || null;
  }

  routeVersion(trip) {
    const dt = trip.serviceOriginDay != null ? RailTime.fromDayKey(trip.serviceOriginDay) : trip.travelDay;
    const [first, last] = RailTime.travelWindowBounds(dt, trip.precision);
    const possible = this.routeProfiles.filter((p) => profileAccepts(p, trip.train) && p.first <= last && p.last >= first);
    if (trip.scheduleStamp != null && first <= trip.scheduleStamp && trip.scheduleStamp <= last) {
      const hit = possible.find((p) => p.first <= trip.scheduleStamp && trip.scheduleStamp <= p.last);
      if (hit) return hit;
    }
    if (trip.scheduleStamp != null) {
      const chosen = this.routeProfiles.find(
        (p) => profileAccepts(p, trip.train) && p.first <= trip.scheduleStamp && trip.scheduleStamp <= p.last
      );
      if (chosen && !possible.some((p) => p.key === chosen.key)) return null;
    }
    return possible.length === 1 ? possible[0] : null;
  }

  junctionService(trip) {
    const day = trip.scheduleStamp != null
      ? trip.scheduleStamp
      : (trip.serviceOriginDay != null ? trip.serviceOriginDay : RailTime.dayKey(trip.travelDay));
    return this.junctionProfiles.find((p) => p.codes.length && profileAccepts(p, trip.train) && p.first <= day && day <= p.last) || null;
  }

  mapStop(trip, stop) {
    const k = stationKey(stop?.name);
    if (stop?.pin || (k !== "茂名" && k !== "金华西")) return stop;
    const prof = this.corridorVersion(trip);
    if (!prof) return stop;
    if (prof.key === "k831" && k === "金华西") return { name: "金华", pin: null };
    if ((prof.key === "k841" || prof.key === "k842") && k === "茂名") {
      const day = trip.scheduleStamp || trip.serviceOriginDay || RailTime.dayKey(trip.travelDay);
      if (day < 20160910) return { name: "茂名西", pin: null };
    }
    return stop;
  }

  routeFor(trip) {
    if (!trip.train) return null;
    const prof = this.corridorVersion(trip) || this.routeVersion(trip) || this.junctionService(trip);
    if (!prof || !this.routes.has(prof.key)) return null;
    const cand = this.routes.get(prof.key);
    let last = -1;
    for (const raw of journeyStops(trip)) {
      const s = this.mapStop(trip, raw);
      const sid = this.nodeId(s);
      if (sid == null) return null;
      const nxt = cand.stationIds.indexOf(sid);
      if (nxt < 0 || nxt <= last) return null;
      last = nxt;
    }
    return cand;
  }

  pathSteps(line, u, v) {
    if (u === v || line.isUnopened) return null;
    const queue = [u];
    const parents = new Map();
    const seen = new Set([u]);
    let pos = 0;
    while (pos < queue.length && !seen.has(v)) {
      const node = queue[pos];
      pos += 1;
      for (let i = 0; i < line.intervals.length; i += 1) {
        const iv = line.intervals[i];
        if (iv.manualOnly) continue;
        if (iv.fromId === node || iv.toId === node) {
          const nxt = iv.fromId === node ? iv.toId : iv.fromId;
          if (!seen.has(nxt)) {
            seen.add(nxt);
            parents.set(nxt, [node, i]);
            queue.push(nxt);
          }
        }
      }
    }
    if (!seen.has(v)) return null;
    const out = [];
    let n = v;
    while (parents.has(n)) {
      const [prev, step] = parents.get(n);
      out.push(step);
      n = prev;
    }
    out.reverse();
    return out;
  }

  walk(edges, start) {
    const nodes = [start];
    let at = start;
    for (const e of edges) {
      const iv = this.features[e.line].intervals[e.step];
      if (iv.fromId !== at && iv.toId !== at) return null;
      at = iv.fromId === at ? iv.toId : iv.fromId;
      nodes.push(at);
    }
    return nodes;
  }

  regularTrack(edge) {
    const f = this.features[edge.line];
    return f.kind === Track.CONVENTIONAL || this.mixedTrafficLines.has(f.name);
  }

  needsDetourCheck(path, u, v) {
    const a = this.stations[u];
    const b = this.stations[v];
    const direct = Math.hypot(a.x - b.x, a.y - b.y);
    let len = 0;
    for (const e of path) len += this.distances.get(edgeKey(e)) || 0;
    return len > Math.max(2.2 * direct, direct + 50.0);
  }

  lineIdsAtNode(node) {
    const set = new Set();
    for (const e of this.connections[node] || []) set.add(e.line);
    return Array.from(set).sort((a, b) => a - b);
  }

  lineRuns(start, lineId) {
    const seen = new Set([start]);
    const queue = [{ end: start, edges: [] }];
    let i = 0;
    while (i < queue.length) {
      const cur = queue[i];
      i += 1;
      for (const e of this.connections[cur.end]) {
        if (e.line !== lineId) continue;
        const iv = this.features[lineId].intervals[e.step];
        const nxt = iv.fromId === cur.end ? iv.toId : iv.fromId;
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push({ end: nxt, edges: [...cur.edges, e] });
        }
      }
    }
    return queue.slice(1);
  }

  linkedRuns(start) {
    const runs = [];
    const queue = [{ end: start, edges: [], seen: new Set([start]) }];
    let i = 0;
    while (i < queue.length) {
      const step = queue[i];
      i += 1;
      for (const e of this.connections[step.end]) {
        const iv = this.features[e.line].intervals[e.step];
        const v = iv.fromId === step.end ? iv.toId : iv.fromId;
        if (step.seen.has(v)) continue;
        const nextEdges = [...step.edges, e];
        if (this.stations[v].isJunction) {
          const ns = new Set(step.seen);
          ns.add(v);
          queue.push({ end: v, edges: nextEdges, seen: ns });
        } else if (step.edges.length > 0) {
          runs.push({ end: v, edges: nextEdges });
        }
      }
    }
    return runs;
  }

  _dijkstra(source, { excluding = null, target = null, ordinary = false, manualPenalty = 1.5 } = {}) {
    const n = this.stations.length;
    const cost = new Float64Array(n);
    cost.fill(Infinity);
    const parentNode = new Int32Array(n);
    parentNode.fill(-1);
    const parentEdge = new Array(n).fill(null);

    cost[source] = 0;
    const heap = new MinHeap();
    heap.push(0, source);

    while (heap.size > 0) {
      const [d, u] = heap.pop();
      if (d > cost[u]) continue;
      if (target != null && u === target) break;
      const adj = this.connections[u];
      for (let i = 0; i < adj.length; i += 1) {
        const e = adj[i];
        if (ordinary && !this.regularTrack(e)) continue;
        const iv = this.features[e.line].intervals[e.step];
        const v = u === iv.fromId ? iv.toId : iv.fromId;
        if (excluding && excluding.has(v)) continue;
        const km = this.distances.get(edgeKey(e));
        if (km == null) continue;
        const nxt = d + km + (iv.manualOnly ? manualPenalty : 0);
        if (nxt < cost[v]) {
          cost[v] = nxt;
          parentNode[v] = u;
          parentEdge[v] = e;
          heap.push(nxt, v);
        }
      }
    }
    return { cost, parentNode, parentEdge };
  }

  _backtrack(parentNode, parentEdge, end) {
    const path = [];
    let u = end;
    while (parentNode[u] !== -1) {
      path.push(parentEdge[u]);
      u = parentNode[u];
    }
    return path;
  }

  throughPath(a, b, { ordinary = false, excluding = null } = {}) {
    if (a === b || !this.connections[a].length || !this.connections[b].length) return [];
    const { parentNode, parentEdge } = this._dijkstra(a, { excluding, target: b, ordinary });
    return this._backtrack(parentNode, parentEdge, b).reverse();
  }

  lineNames(edges) {
    const names = [];
    for (const e of edges) {
      const title = this.featureTitle(this.features[e.line]);
      if (!names.length || names[names.length - 1] !== title) names.push(title);
    }
    return names.join(" → ");
  }

  routeSummary(edges, start) {
    const nodes = this.walk(edges, start);
    if (!nodes) return "";
    const titles = [this.stations[start].name];
    for (let k = 1; k < edges.length; k += 1) {
      if (edges[k - 1].line !== edges[k].line) {
        titles.push(this.stations[nodes[k]].routingName);
      }
    }
    if (nodes.length > 1) titles.push(this.stations[nodes[nodes.length - 1]].routingName);
    return titles.join(" → ");
  }

  selectionKey(edges) {
    const keys = edges.map((e) => {
      const line = this.features[e.line];
      const iv = line.intervals[e.step];
      return pieceEdgeKey(line.name, line.layer, this.stations[iv.fromId].name, this.stations[iv.toId].name);
    });
    return "path:" + JSON.stringify(keys);
  }

  _makeOption(line, intervals, ordered = null, label = null, keyOverride = null, preferred = false) {
    const edges = ordered || intervals.map((s) => ({ line: line.id, step: s }));
    const id = keyOverride || (ordered ? this.selectionKey(ordered) : `${line.layer}:${line.name}`);
    const title = label || this.featureTitle(line);
    return {
      id,
      line,
      intervals,
      ordered,
      edges,
      title,
      preferred,
      needsReview: false,
    };
  }

  readSelection(key, fromStop, toStop) {
    if (!key || !key.startsWith("path:")) return null;
    const a = this.nodeId(fromStop);
    const b = this.nodeId(toStop);
    if (a == null || b == null || a === b) return null;
    let keys;
    try {
      keys = JSON.parse(key.slice(5));
    } catch {
      return null;
    }
    if (!Array.isArray(keys) || !keys.length) return null;

    const expand = (lst) => {
      let at = a;
      const res = [];
      for (const k of lst) {
        let part = this.edgesByName.has(k) ? [this.edgesByName.get(k)] : (this.splitEdges.get(k) || []).slice();
        if (!part.length) return null;
        if (!this.walk(part, at)) part.reverse();
        const nodes = this.walk(part, at);
        if (!nodes) return null;
        res.push(...part);
        at = nodes[nodes.length - 1];
      }
      return at === b ? res : null;
    };

    const edges = expand(keys) || expand(keys.slice().reverse());
    if (!edges) return null;
    return this._makeOption(this.features[edges[0].line], [], edges, this.lineNames(edges), key, false);
  }

  suggestions(a, b, { ordinary = false } = {}) {
    if (a === b) return [];
    const first = [];
    for (const lid of this.lineIdsAtNode(a)) {
      for (const run of this.lineRuns(a, lid)) first.push(run);
    }
    const lastMap = new Map();
    for (const lid of this.lineIdsAtNode(b)) {
      for (const run of this.lineRuns(b, lid)) {
        let arr = lastMap.get(run.end);
        if (!arr) {
          arr = [];
          lastMap.set(run.end, arr);
        }
        arr.push(run.edges);
      }
    }
    const direct = [];
    const changes = [];
    for (const { end, edges } of first) {
      if (end === b) {
        direct.push(edges);
        continue;
      }
      for (const back of lastMap.get(end) || []) {
        if (back.length && edges.length && back[0].line !== edges[0].line) {
          const comb = edges.concat(back.slice().reverse());
          const nodes = this.walk(comb, a);
          if (nodes && new Set(nodes).size === nodes.length) {
            changes.push(comb);
          }
        }
      }
    }
    changes.sort((x, y) => x.length - y.length);
    const multi = this.throughPath(a, b);
    const result = direct.concat(changes);
    const seenPaths = new Set(result.map(edgeTupleStr));

    for (const { end, edges } of this.linkedRuns(a)) {
      const k = edgeTupleStr(edges);
      if (end === b && !seenPaths.has(k)) {
        result.push(edges);
        seenPaths.add(k);
      }
    }
    if (multi.length) {
      const k = edgeTupleStr(multi);
      if (!seenPaths.has(k)) {
        result.splice(direct.length, 0, multi);
        seenPaths.add(k);
      }
    }
    if (ordinary) {
      const regular = this.throughPath(a, b, { ordinary: true });
      const k = edgeTupleStr(regular);
      if (regular.length && !seenPaths.has(k)) {
        result.push(regular);
        seenPaths.add(k);
      }
    }
    const sortedKeys = Array.from(this.routes.keys()).sort();
    for (const rKey of sortedKeys) {
      const r = this.routes.get(rKey);
      let path = routePortion(r, a, b);
      if (!path) {
        const rev = routePortion(r, b, a);
        if (rev) path = rev.slice().reverse();
      }
      if (path && path.length) {
        const k = edgeTupleStr(path);
        if (!seenPaths.has(k)) {
          const nodes = this.walk(path, a);
          if (nodes && nodes[nodes.length - 1] === b && new Set(nodes).size === nodes.length) {
            result.push(path);
            seenPaths.add(k);
          }
        }
      }
    }

    const primary = [];
    const mixed = [];
    const longDetours = [];
    for (const p of result) {
      if (this.needsDetourCheck(p, a, b)) longDetours.push(p);
      else if (ordinary && !p.every((e) => this.regularTrack(e))) mixed.push(p);
      else primary.push(p);
    }
    return primary.concat(mixed, longDetours);
  }

  checkpoints(a, b, { excluding = null, following = null } = {}) {
    if (a === b) return [];
    const left = this._dijkstra(a, { excluding });
    if (!Number.isFinite(left.cost[b])) return [];
    const right = this._dijkstra(b, { excluding });

    let rows = [];
    const byLine = new Map();
    for (let u = 0; u < this.stations.length; u += 1) {
      if (!Number.isFinite(left.cost[u]) || !Number.isFinite(right.cost[u]) || u === b) continue;
      const prefix = this._backtrack(left.parentNode, left.parentEdge, u).reverse();
      const nodes = this.walk(prefix, a);
      if (!nodes || nodes.includes(b)) continue;
      const earlier = new Set(nodes);
      if (u !== a) {
        const tail = this._backtrack(right.parentNode, right.parentEdge, u);
        const rest = this.walk(tail, u);
        if (rest && rest.slice(1).every((id) => !earlier.has(id))) {
          rows.push({
            id: `S${u}`,
            line: null,
            station: u,
            prefix,
            remainder: tail,
            score: left.cost[u] + right.cost[u],
          });
        }
      }
      for (const e of this.connections[u]) {
        const f = this.features[e.line];
        const iv = f.intervals[e.step];
        const v = iv.fromId === u ? iv.toId : iv.fromId;
        if (!f.name || earlier.has(v) || !Number.isFinite(right.cost[v])) continue;
        const km = this.distances.get(edgeKey(e));
        if (km == null) continue;
        const score = left.cost[u] + km + (iv.manualOnly ? 1.5 : 0) + right.cost[v];
        const prev = byLine.get(f.id);
        if (
          prev &&
          (prev.score < score - 0.001 || (Math.abs(prev.score - score) < 0.001 && prev.prefix.length <= prefix.length + 1))
        ) {
          continue;
        }
        const restEdges = this._backtrack(right.parentNode, right.parentEdge, v);
        const tailNodes = this.walk(restEdges, v);
        if (tailNodes && tailNodes.every((id) => !earlier.has(id))) {
          byLine.set(f.id, {
            id: `L${f.id}`,
            line: f.id,
            station: null,
            prefix: [...prefix, e],
            remainder: restEdges,
            score,
          });
        }
      }
    }

    if (following && following.length) {
      const fNodes = this.walk(following, a);
      const exclOk = !excluding || fNodes?.every((id) => !excluding.has(id));
      if (fNodes && fNodes[fNodes.length - 1] === b && new Set(fNodes).size === fNodes.length && exclOk) {
        const score = following.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
        const members = new Set(fNodes);
        rows = rows.filter((r) => !members.has(r.station));
        const usedLines = new Set();
        for (let i = 0; i < following.length; i += 1) {
          const pref = following.slice(0, i + 1);
          const tail = following.slice(i + 1);
          if (fNodes[i + 1] !== b) {
            rows.push({
              id: `S${fNodes[i + 1]}`,
              line: null,
              station: fNodes[i + 1],
              prefix: pref,
              remainder: tail,
              score,
            });
          }
          if (!usedLines.has(following[i].line)) {
            usedLines.add(following[i].line);
            byLine.set(following[i].line, {
              id: `L${following[i].line}`,
              line: following[i].line,
              station: null,
              prefix: pref,
              remainder: tail,
              score,
            });
          }
        }
      }
    }

    for (const v of byLine.values()) rows.push(v);
    rows.sort((x, y) => {
      const sx = Math.round(x.score * 10);
      const sy = Math.round(y.score * 10);
      if (sx !== sy) return sx - sy;
      if (x.prefix.length !== y.prefix.length) return x.prefix.length - y.prefix.length;
      return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
    });
    return rows;
  }

  junctionPath(a, b, trip) {
    const date = trip.serviceOriginDay != null ? trip.serviceOriginDay : RailTime.dayKey(trip.travelDay);
    const rk = journeyRoutingKind(trip);
    const ends = new Set([this.stations[a].name, this.stations[b].name]);
    if (rk === Track.CONVENTIONAL && !this.stations[a].isJunction && !this.stations[b].isJunction) {
      const paths = [];
      for (const { end, edges } of this.linkedRuns(a)) {
        if (
          end === b &&
          edges.some((e) => this.features[e.line].accessOnly) &&
          edges.every((e) => this.regularTrack(e) && !this.features[e.line].intervals[e.step].manualOnly) &&
          !this.needsDetourCheck(edges, a, b)
        ) {
          const rev = edges.slice().reverse();
          const eStr = edgeTupleStr(edges);
          const rStr = edgeTupleStr(rev);
          const hitRoute = Array.from(this.routes.values()).some((r) => {
            if (date < r.profile.first) return false;
            const p1 = routePortion(r, a, b);
            if (p1 && edgeTupleStr(p1) === eStr) return true;
            const p2 = routePortion(r, b, a);
            return p2 && edgeTupleStr(p2) === rStr;
          });
          if (hitRoute) paths.push(edges);
        }
      }
      if (paths.length === 1) return paths[0];
    }
    let key = null;
    if (ends.has("桂林北")) key = "guiguang";
    else if (["洞口", "隆回", "邵阳西", "邵阳", "邵东", "双峰北"].some((n) => ends.has(n))) key = "shaoyang";
    if (!key) return null;
    const corridor = this.routes.get(key);
    if (!corridor || date < corridor.profile.first) return null;
    let path = routePortion(corridor, a, b);
    if (!path) {
      const rev = routePortion(corridor, b, a);
      if (rev) path = rev.slice().reverse();
    }
    if (!path || !path.length) return null;
    if (rk === Track.CONVENTIONAL && !path.every((e) => this.regularTrack(e))) return null;
    return path;
  }

  hasNewConnection(trip) {
    const stops = journeyStops(trip);
    for (let i = 0; i < stops.length - 1; i += 1) {
      const a = this.nodeId(stops[i]);
      const b = this.nodeId(stops[i + 1]);
      if (a != null && b != null && (!trip.routeChoices || !(legPairKey(stops[i], stops[i + 1]) in trip.routeChoices))) {
        if (this.junctionPath(a, b, trip)) return true;
      }
    }
    return false;
  }

  _directOptions(a, b, stored) {
    const u = this.nodeId(a);
    const v = this.nodeId(b);
    if (u == null || v == null || u === v) return [];
    const direct = [];
    const vLines = new Set(this.linesAt[v]);
    for (const lid of this.linesAt[u]) {
      if (vLines.has(lid)) {
        const steps = this.pathSteps(this.features[lid], u, v);
        if (steps) {
          const opt = this._makeOption(this.features[lid], steps);
          opt.needsReview = this.needsDetourCheck(opt.edges, u, v);
          direct.push(opt);
        }
      }
    }
    if (stored && !stored.startsWith("path:") && stored.includes("/") && stored.includes("#")) {
      for (const route of this.suggestions(u, v)) {
        if (!route.length) continue;
        const startE = route[0];
        const endE = route[route.length - 1];
        if (startE.line === endE.line) continue;
        const cut = route.findIndex((e) => e.line === endE.line);
        const nodes = this.walk(route, u);
        if (cut < 0 || !nodes) continue;
        const left = this.features[startE.line];
        const right = this.features[endE.line];
        const change = this.stations[nodes[cut]].name;
        const key = [left.name, right.name].sort().join("/") + "#" + change;
        if (key === stored) {
          direct.push(this._makeOption(left, [], route, `经${change} · ${this.lineNames(route)}`, key));
          break;
        }
      }
    }
    return direct;
  }

  _automaticOption(options, trip) {
    const pref = options.find((o) => o.preferred);
    if (pref) return pref;
    const rk = journeyRoutingKind(trip);
    const eligible = options.filter(
      (o) =>
        !o.needsReview &&
        !o.ordered &&
        (rk == null || o.line.kind === rk || (rk === Track.INTERCITY && o.line.name === "广深线"))
    );
    return eligible.length === 1 ? eligible[0] : null;
  }

  legs(trip) {
    const stops = journeyStops(trip);
    let profile = this.routeFor(trip);
    if (!profile) {
      const cv = this.corridorVersion(trip);
      if (cv && this.routes.has(cv.key)) profile = this.routes.get(cv.key);
      else {
        const jv = this.junctionService(trip);
        if (jv && this.routes.has(jv.key)) profile = this.routes.get(jv.key);
      }
    }
    const mapped = stops.map((s) => this.mapStop(trip, s));
    const nodeIds = mapped.map((s) => this.nodeId(s));
    const segments = [];
    let idxS = 0;
    while (idxS < stops.length - 1) {
      if (nodeIds[idxS] != null && nodeIds[idxS + 1] == null) {
        let nxtOk = idxS + 2;
        while (nxtOk < stops.length && nodeIds[nxtOk] == null) nxtOk += 1;
        if (nxtOk < stops.length) {
          segments.push([idxS, nxtOk, stops.slice(idxS + 1, nxtOk).map((s) => s.name)]);
          idxS = nxtOk;
          continue;
        }
      }
      segments.push([idxS, idxS + 1, []]);
      idxS += 1;
    }

    return segments.map(([ia, ib, bridgedOver], i) => {
      const rawA = stops[ia];
      const rawB = stops[ib];
      const fromStop = mapped[ia];
      const toStop = mapped[ib];
      const pkey = legPairKey(rawA, rawB);
      const saved = trip.routeChoices ? (trip.routeChoices[pkey] ?? null) : null;
      const choices = this._directOptions(fromStop, toStop, saved);
      const aId = nodeIds[ia];
      const bId = nodeIds[ib];
      if (aId != null && bId != null) {
        let path = profile ? routePortion(profile, aId, bId) : null;
        if (!path) path = this.junctionPath(aId, bId, trip);
        if (path && path.length) {
          const pStr = edgeTupleStr(path);
          const hit = choices.findIndex((c) => edgeTupleStr(c.edges) === pStr);
          if (hit >= 0) {
            choices[hit].preferred = true;
          } else {
            const profHit = profile && routePortion(profile, aId, bId);
            const keyOv = profHit && edgeTupleStr(profHit) === pStr ? profile.profile.key : this.selectionKey(path);
            choices.unshift(this._makeOption(this.features[path[0].line], [], path, this.lineNames(path), keyOv, true));
          }
        }
      }
      if (saved && saved.startsWith("path:")) {
        const manual = this.readSelection(saved, fromStop, toStop);
        if (manual && !choices.some((c) => c.id === saved)) choices.push(manual);
      }
      let selected = null;
      if (saved === "none") selected = null;
      else if (saved != null) selected = choices.find((c) => c.id === saved) || null;
      else selected = this._automaticOption(choices, trip);

      const canonA = this.canonicalStationKey(stationKey(fromStop.name));
      const canonB = this.canonicalStationKey(stationKey(toStop.name));
      const aliasedStart = aId != null && stationKey(rawA.name) !== canonA ? canonA : null;
      const aliasedEnd = bId != null && stationKey(rawB.name) !== canonB ? canonB : null;
      return {
        id: i,
        key: pkey,
        start: rawA,
        end: rawB,
        fromStop,
        toStop,
        savedChoice: saved,
        options: choices,
        selected,
        bridgedOver,
        aliasedStart,
        aliasedEnd,
      };
    });
  }

  matchedEdges(trip) {
    const res = [];
    for (const lg of this.legs(trip)) {
      if (lg.selected) res.push(...lg.selected.edges);
    }
    return res;
  }

  edgePolylines(edges) {
    return edges.map((e) => this.geomMap.get(edgeKey(e)) || []);
  }

  savedPiece(edge) {
    const f = this.features[edge.line];
    const iv = f.intervals[edge.step];
    const polys = this.geomMap.get(edgeKey(edge)) || [];
    const bytes = encodePolylines(polys);
    return {
      name: f.name,
      kind: f.kind != null ? f.kind : Track.CONVENTIONAL,
      a: this.stations[iv.fromId].name,
      b: this.stations[iv.toId].name,
      pointsB64: bytesToBase64(bytes),
      shapeIndex: null,
    };
  }

  reusableTrack(trip) {
    const oldOrig = journeyFrozen(trip);
    if (!oldOrig) return null;
    if (this.version !== this.corridorAtlas || oldOrig.atlas !== this.version) return oldOrig;
    const old = {
      ...oldOrig,
      pieces: oldOrig.pieces.map((p) => ({ ...p })),
    };
    if (old.pieces.some((p) => this.splitEdges.has(makePieceKey(p)))) {
      const recorded = old.pieces;
      const expanded = [];
      for (let idx = 0; idx < recorded.length; idx += 1) {
        const p = recorded[idx];
        const chainRaw = this.splitEdges.get(makePieceKey(p));
        if (!chainRaw) {
          expanded.push(p);
          continue;
        }
        const chain = chainRaw.slice();
        const endpoints = new Set([p.a, p.b]);
        const head = this.savedPiece(chain[0]);
        const tail = this.savedPiece(chain[chain.length - 1]);
        const start = endpoints.has(head.a) ? head.a : head.b;
        const finish = endpoints.has(tail.a) ? tail.a : tail.b;
        const left = idx > 0 ? new Set([recorded[idx - 1].a, recorded[idx - 1].b]) : new Set([stationKey(trip.origin.name)]);
        const right = idx + 1 < recorded.length ? new Set([recorded[idx + 1].a, recorded[idx + 1].b]) : new Set([stationKey(trip.destination.name)]);
        if (left.has(finish) || right.has(start)) chain.reverse();
        for (const e of chain) expanded.push(this.savedPiece(e));
      }
      old.pieces = expanded;
    }
    if (!old.complete) {
      const current = this.matchedEdges(trip);
      const prevKeys = new Set(old.pieces.map(makePieceKey));
      const availKeys = new Set(current.map((e) => makePieceKey(this.savedPiece(e))));
      let isStrictSubset = prevKeys.size < availKeys.size;
      if (isStrictSubset) {
        for (const pk of prevKeys) {
          if (!availKeys.has(pk)) {
            isStrictSubset = false;
            break;
          }
        }
      }
      if (isStrictSubset) return null;
      const stopSet = new Set(journeyStops(trip).map((s) => stationKey(s.name)));
      const hasCorridorStation = Array.from(this.corridorStationNames).some((n) => stopSet.has(n));
      if (this.junctionService(trip) || this.hasNewConnection(trip) || this.corridorVersion(trip) || hasCorridorStation) {
        return null;
      }
    }
    for (const p of old.pieces) {
      const pk = makePieceKey(p);
      if (!this.edgesByName.has(pk)) {
        const removedHit = this.corridorRemove.some(
          (r) => r.length === 3 && p.name === r[0] && ((p.a === r[1] && p.b === r[2]) || (p.a === r[2] && p.b === r[1]))
        );
        if (removedHit) return null;
      }
    }
    return old;
  }

  savedTrack(trip) {
    const old = this.reusableTrack(trip);
    if (old) return old;
    const lgList = this.legs(trip);
    const selected = lgList.map((lg) => lg.selected).filter(Boolean);
    const pieces = [];
    for (const opt of selected) {
      for (const e of opt.edges) pieces.push(this.savedPiece(e));
    }
    let routeName = null;
    if (!trip.routeChoices) {
      const r = this.routeFor(trip);
      if (r) routeName = r.profile.name;
    }
    return {
      stamp: journeyTrackStamp(trip),
      atlas: this.version,
      pieces,
      complete: lgList.length > 0 && lgList.length === selected.length,
      routeName,
    };
  }

  capture(trip) {
    const res = prepareJourney(trip, { touchModified: true });
    if (!this.reusableTrack(res)) {
      res.savedTrack = null;
      const track = this.savedTrack(res);
      if (track.pieces.length) res.savedTrack = track;
    }
    return res;
  }

  requiresHistoricalMap(track) {
    return track.atlas !== this.version || track.pieces.some((p) => !this.edgesByName.has(makePieceKey(p)));
  }

  ridden(items) {
    const result = new Map();
    const today = RailTime.todayStart();
    for (const item of items) {
      if (RailTime.startOfDay(item.travelDay) > today) continue;
      const track = this.reusableTrack(item);
      let edges;
      if (track) {
        if (this.requiresHistoricalMap(track)) continue;
        edges = track.pieces.map((p) => this.edgesByName.get(makePieceKey(p))).filter(Boolean);
      } else {
        edges = this.matchedEdges(item);
      }
      for (const e of edges) {
        let set = result.get(e.line);
        if (!set) {
          set = new Set();
          result.set(e.line, set);
        }
        set.add(e.step);
      }
    }
    return result;
  }

  historicPieces(items) {
    const today = RailTime.todayStart();
    const past = items.filter((j) => RailTime.startOfDay(j.travelDay) <= today);
    if (!past.some((j) => {
      const t = this.reusableTrack(j);
      return t && this.requiresHistoricalMap(t);
    })) {
      return [];
    }
    const keys = new Set();
    for (const j of past) {
      const t = this.savedTrack(j);
      if (!this.requiresHistoricalMap(t)) {
        for (const p of t.pieces) keys.add(makePieceKey(p));
      }
    }
    const out = [];
    for (const j of past) {
      const t = this.reusableTrack(j);
      if (t && this.requiresHistoricalMap(t)) {
        for (const p of t.pieces) {
          const pk = makePieceKey(p);
          if (!keys.has(pk)) {
            keys.add(pk);
            out.push(p);
          }
        }
      }
    }
    return out;
  }

  _serializeOption(opt, startNodeId) {
    if (!opt) return null;
    const km = opt.edges.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
    return {
      id: opt.id,
      title: opt.title,
      lineName: opt.line.name,
      kind: opt.line.kind != null ? opt.line.kind : Track.CONVENTIONAL,
      preferred: Boolean(opt.preferred),
      needsReview: Boolean(opt.needsReview),
      summary: startNodeId != null ? this.routeSummary(opt.edges, startNodeId) : opt.title,
      km: Math.round(km * 10) / 10,
      edgeCount: opt.edges.length,
      polylines: this.edgePolylines(opt.edges),
    };
  }

  previewJourney(draft) {
    const legs = this.legs(draft);
    const ordFlag = journeyRoutingKind(draft) === Track.CONVENTIONAL;
    let matched = 0;
    let recommendedCount = 0;
    const legsOut = legs.map((lg) => {
      const u = this.nodeId(lg.fromStop);
      const v = this.nodeId(lg.toStop);
      const sel = lg.selected;
      if (sel) matched += 1;
      const savedC = lg.savedChoice;
      let mode = "missing";
      let recommended = null;
      let hasSuggestions = false;
      if (savedC === "none") {
        mode = "disabled";
      } else if (sel) {
        mode = savedC ? "manual" : "auto";
      } else if (u != null && v != null && this.connections[u].length && this.connections[v].length) {
        const sugg = this.suggestions(u, v, { ordinary: ordFlag });
        hasSuggestions = sugg.length > 0;
        const safe = sugg.find(
          (p) => !this.needsDetourCheck(p, u, v) && (!ordFlag || p.every((e) => this.regularTrack(e)))
        );
        if (safe) {
          mode = "recommended";
          recommendedCount += 1;
          const km = safe.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
          recommended = {
            id: this.selectionKey(safe),
            title: this.lineNames(safe),
            km: Math.round(km * 10) / 10,
            summary: this.routeSummary(safe, u),
          };
        } else if (hasSuggestions) {
          mode = "review";
        }
      }
      return {
        id: lg.id,
        key: lg.key,
        startName: lg.start.name,
        endName: lg.end.name,
        startResolved: u != null,
        endResolved: v != null,
        startHasTrack: u != null && this.connections[u].length > 0,
        endHasTrack: v != null && this.connections[v].length > 0,
        mode,
        savedChoice: savedC,
        selected: this._serializeOption(sel, u),
        optionCount: lg.options.length,
        recommended,
        hasSuggestions,
        bridgedOver: lg.bridgedOver || [],
        aliasedStart: lg.aliasedStart,
        aliasedEnd: lg.aliasedEnd,
      };
    });
    return { matchedLegs: matched, totalLegs: legs.length, recommendedCount, legs: legsOut };
  }

  getLegOptions(draft, legIndex) {
    const legs = this.legs(draft);
    const lg = legs[legIndex];
    if (!lg) return null;
    const u = this.nodeId(lg.fromStop);
    const v = this.nodeId(lg.toStop);
    const ordinary = journeyRoutingKind(draft) === Track.CONVENTIONAL;
    const primary = lg.options.map((o) => this._serializeOption(o, u));
    const seen = new Set(lg.options.map((o) => edgeTupleStr(o.edges)));
    const suggestionsOut = [];
    if (u != null && v != null) {
      for (const path of this.suggestions(u, v, { ordinary })) {
        const key = edgeTupleStr(path);
        if (seen.has(key)) continue;
        seen.add(key);
        const km = path.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
        suggestionsOut.push({
          id: this.selectionKey(path),
          title: this.lineNames(path),
          lineName: this.features[path[0].line].name,
          kind: this.features[path[0].line].kind != null ? this.features[path[0].line].kind : Track.CONVENTIONAL,
          preferred: false,
          needsReview: this.needsDetourCheck(path, u, v),
          mixedCategory: ordinary && !path.every((e) => this.regularTrack(e)),
          summary: this.routeSummary(path, u),
          km: Math.round(km * 10) / 10,
          edgeCount: path.length,
          polylines: this.edgePolylines(path),
        });
      }
    }
    return {
      key: lg.key,
      startName: lg.start.name,
      endName: lg.end.name,
      startID: u,
      endID: v,
      startHasTrack: u != null && this.connections[u].length > 0,
      endHasTrack: v != null && this.connections[v].length > 0,
      savedChoice: lg.savedChoice,
      current: this._serializeOption(lg.selected, u),
      options: primary,
      suggestions: suggestionsOut.slice(0, 80),
      bridgedOver: lg.bridgedOver || [],
      aliasedStart: lg.aliasedStart,
      aliasedEnd: lg.aliasedEnd,
    };
  }

  getCheckpoints(draft, legIndex, q = "", prefixKey = null) {
    const legs = this.legs(draft);
    const lg = legs[legIndex];
    if (!lg) return { items: [], prefixSummary: "" };
    const u = this.nodeId(lg.fromStop);
    const v = this.nodeId(lg.toStop);
    if (u == null || v == null) return { items: [], prefixSummary: "" };
    let prefixEdges = [];
    const excl = new Set();
    let at = u;
    if (prefixKey && prefixKey.startsWith("path:")) {
      try {
        const keys = JSON.parse(prefixKey.slice(5));
        for (const k of keys) {
          const e = this.edgesByName.get(k);
          if (e) {
            prefixEdges.push(e);
            const nodes = this.walk([e], at);
            if (nodes) {
              excl.add(at);
              at = nodes[nodes.length - 1];
            }
          }
        }
      } catch {
        prefixEdges = [];
        excl.clear();
        at = u;
      }
    }
    const following = lg.selected && !prefixEdges.length ? lg.selected.edges : null;
    const rawItems = this.checkpoints(at, v, { excluding: excl, following });
    const qt = cleanText(q);
    const out = [];
    for (const item of rawItems) {
      let title;
      let cat;
      if (item.line != null) {
        const f = this.features[item.line];
        title = this.featureTitle(f);
        cat = f.name.includes("联络线") || f.name.includes("接轨") ? "联络线" : "线路";
        if (qt && !(title.includes(qt) || f.name.includes(qt) || this.featureMatches(f, qt))) continue;
      } else {
        const st = this.stations[item.station];
        title = st.routingName;
        cat = st.isJunction ? "接轨点" : "经由站";
        if (qt && !(title.includes(qt) || st.name.includes(qt))) continue;
      }
      const pref = prefixEdges.concat(item.prefix);
      const full = pref.concat(item.remainder);
      const km = full.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
      out.push({
        id: item.id,
        category: cat,
        title,
        prefixKey: this.selectionKey(pref),
        fullKey: this.selectionKey(full),
        prefixSummary: this.routeSummary(pref, u),
        summary: this.routeSummary(full, u),
        lineNames: this.lineNames(full),
        km: Math.round(km * 10) / 10,
        polylines: this.edgePolylines(full),
      });
      if (out.length >= 100) break;
    }
    return {
      items: out,
      currentNode: this.stations[at].routingName,
      prefixSummary: prefixEdges.length ? this.routeSummary(prefixEdges, u) : "",
    };
  }

  getSegments(nodeId, startId = nodeId, targetId = null, prefixKey = null) {
    let curNode = nodeId;
    let prefixEdges = [];
    if (prefixKey && prefixKey.startsWith("path:")) {
      try {
        const keys = JSON.parse(prefixKey.slice(5));
        let at = startId;
        for (const k of keys) {
          const e = this.edgesByName.get(k);
          if (e) {
            const nodes = this.walk([e], at);
            if (nodes) {
              prefixEdges.push(e);
              at = nodes[nodes.length - 1];
            }
          }
        }
        curNode = at;
      } catch {
        prefixEdges = [];
      }
    }
    const lineGroups = [];
    for (const lid of this.lineIdsAtNode(curNode)) {
      const f = this.features[lid];
      const runs = [];
      for (const { end, edges } of this.lineRuns(curNode, lid)) {
        const st = this.stations[end];
        if (st.isJunction && end !== targetId) continue;
        const full = prefixEdges.concat(edges);
        const km = edges.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
        runs.push({
          endId: end,
          endName: st.routingName,
          isTarget: targetId === end,
          key: this.selectionKey(full),
          km: Math.round(km * 10) / 10,
          summary: this.routeSummary(full, startId),
          polylines: this.edgePolylines(full),
        });
      }
      if (runs.length) {
        runs.sort((a, b) => (a.isTarget !== b.isTarget ? (a.isTarget ? -1 : 1) : a.km - b.km));
        lineGroups.push({
          lineId: lid,
          title: this.featureTitle(f),
          kind: f.kind != null ? f.kind : Track.CONVENTIONAL,
          runs: runs.slice(0, 60),
        });
      }
    }
    const linkedRuns = [];
    const seenLk = new Set();
    for (const { end, edges } of this.linkedRuns(curNode)) {
      if (new Set(edges.map((e) => e.line)).size <= 1) continue;
      const tk = edgeTupleStr(edges);
      if (seenLk.has(tk)) continue;
      seenLk.add(tk);
      const st = this.stations[end];
      if (st.isJunction && end !== targetId) continue;
      const full = prefixEdges.concat(edges);
      const km = edges.reduce((s, e) => s + (this.distances.get(edgeKey(e)) || 0), 0);
      linkedRuns.push({
        endId: end,
        endName: st.routingName,
        isTarget: targetId === end,
        key: this.selectionKey(full),
        lineNames: this.lineNames(edges),
        km: Math.round(km * 10) / 10,
        summary: this.routeSummary(full, startId),
        polylines: this.edgePolylines(full),
      });
    }
    linkedRuns.sort((a, b) => (a.isTarget !== b.isTarget ? (a.isTarget ? -1 : 1) : a.km - b.km));
    return {
      nodeId: curNode,
      nodeName: this.stations[curNode]?.routingName || "",
      lineGroups,
      linkedRuns: linkedRuns.slice(0, 80),
    };
  }

  buildFootprints(items, focusTicketId = null) {
    const active = focusTicketId ? items.filter((j) => j.id === focusTicketId) : items;
    const polylines = [];
    const visited = new Set();
    const today = RailTime.todayStart();
    for (const j of active) {
      if (!focusTicketId && RailTime.startOfDay(j.travelDay) > today) continue;
      for (const s of journeyStops(j)) {
        const k = stationKey(s.name);
        if (k) visited.add(k);
      }
      const track = this.savedTrack(j);
      for (const p of track.pieces) {
        const polys = piecePolylines(p);
        for (const poly of polys) polylines.push(poly);
      }
    }
    let focusStations = [];
    if (focusTicketId && active.length === 1) {
      const stops = journeyStops(active[0]);
      focusStations = stops.map((s, idx) => {
        const pt = this.resolve(this.mapStop(active[0], s));
        return pt
          ? {
              name: s.name,
              x: pt[0],
              y: pt[1],
              role: idx === 0 ? "origin" : idx === stops.length - 1 ? "destination" : "via",
            }
          : null;
      }).filter(Boolean);
    }
    return {
      polylines,
      rideCount: active.filter((j) => focusTicketId || RailTime.startOfDay(j.travelDay) <= today).length,
      stationCount: visited.size,
      focusStations,
      bounds: computeBounds(polylines),
    };
  }

  buildHeatmap(items) {
    const today = RailTime.todayStart();
    const table = new Map();
    let gaps = 0;
    const shortLabel = (name) => {
      const idx = name.indexOf("接轨点·");
      return idx >= 0 ? name.slice(0, idx) + "接轨点" : name;
    };
    for (const ticket of items) {
      if (RailTime.startOfDay(ticket.travelDay) > today) continue;
      const track = this.savedTrack(ticket);
      if (!track.complete) gaps += 1;
      const seen = new Set();
      const nodes = journeyStops(ticket).map((s) => stationKey(this.mapStop(ticket, s).name));
      const pieces = track.pieces;
      for (let i = 0; i < pieces.length; i += 1) {
        const p = pieces[i];
        const key = makePieceKey(p);
        if (seen.has(key)) continue;
        seen.add(key);
        let seg = table.get(key);
        if (!seg) {
          const polys = piecePolylines(p);
          const box = computeBounds(polys);
          if (!box) continue;
          seg = {
            id: key,
            a: p.a,
            b: p.b,
            fromLabel: shortLabel(p.a),
            toLabel: shortLabel(p.b),
            title: `${shortLabel(p.a)} ↔ ${shortLabel(p.b)}`,
            line: this.displayName(p.name, p.kind),
            kind: p.kind,
            polylines: polys,
            bounds: [box[0] - 0.015, box[1] - 0.015, box[2] + 0.015, box[3] + 0.015],
            ids: [],
            forward: 0,
            reverse: 0,
          };
          table.set(key, seg);
        }
        const shared = (other) => {
          const matches = [];
          if (other.a === p.a || other.b === p.a) matches.push(p.a);
          if (other.a === p.b || other.b === p.b) matches.push(p.b);
          return matches.length === 1 ? matches[0] : null;
        };
        const incoming = i > 0 ? shared(pieces[i - 1]) : null;
        const outgoing = i + 1 < pieces.length ? shared(pieces[i + 1]) : null;
        let startNode = null;
        if (incoming && incoming !== outgoing) startNode = incoming;
        else if (outgoing && !incoming) startNode = outgoing === p.a ? p.b : p.a;
        else {
          const ia = nodes.indexOf(p.a);
          const ib = nodes.indexOf(p.b);
          if (ia >= 0 && ib >= 0 && ia !== ib) startNode = ia < ib ? p.a : p.b;
          else if (i === 0 && nodes.length && (nodes[0] === p.a || nodes[0] === p.b)) startNode = nodes[0];
          else if (i === pieces.length - 1 && nodes.length && (nodes[nodes.length - 1] === p.a || nodes[nodes.length - 1] === p.b)) {
            startNode = nodes[nodes.length - 1] === p.a ? p.b : p.a;
          }
        }
        seg.ids.push(ticket.id);
        if (startNode === seg.a) seg.forward += 1;
        else if (startNode === seg.b) seg.reverse += 1;
      }
    }
    const sections = Array.from(table.values()).map((seg) => {
      const count = seg.ids.length;
      const band = heatBand(count);
      return {
        ...seg,
        count,
        band,
        color: HEAT_COLORS[band],
        unknown: count - seg.forward - seg.reverse,
      };
    });
    sections.sort((x, y) => (y.count !== x.count ? y.count - x.count : x.id < y.id ? -1 : 1));
    return { bands: HEAT_BANDS, colors: HEAT_COLORS, missing: gaps, sections };
  }

  buildTotals(items) {
    const today = RailTime.todayStart();
    let count = 0;
    let partial = 0;
    let estimated = 0;
    let archived = 0;
    let unrecordedStock = 0;
    let totalKm = 0;
    let uniqueKm = 0;
    const byLine = new Map();
    const stockCounts = new Map();
    const visitedStations = new Set();

    for (const trip of items) {
      if (RailTime.startOfDay(trip.travelDay) > today) continue;
      count += 1;
      for (const s of journeyStops(trip)) {
        const k = stationKey(s.name);
        if (k) visitedStations.add(k);
      }
      const track = this.savedTrack(trip);
      if (!track.complete) partial += 1;
      if (this.requiresHistoricalMap(track)) archived += 1;
      const seenLines = new Set();
      let length = 0;
      for (const p of track.pieces) {
        const km = pieceLength(p);
        length += km;
        const lk = makePieceLineKey(p);
        let entry = byLine.get(lk);
        if (!entry) {
          entry = {
            id: lk,
            name: this.displayName(p.name, p.kind),
            kind: p.kind,
            rides: 0,
            km: 0,
            unique: new Set(),
            available: new Set(),
          };
          byLine.set(lk, entry);
        }
        if (!seenLines.has(lk)) {
          seenLines.add(lk);
          entry.rides += 1;
        }
        const pk = makePieceKey(p);
        if (!entry.unique.has(pk)) {
          entry.unique.add(pk);
          entry.km += km;
          uniqueKm += km;
        }
      }
      const recKm = journeyRecordedKm(trip);
      if (recKm != null) totalKm += recKm;
      else {
        totalKm += length;
        if (length > 0) estimated += 1;
      }
      const models = trip.stock?.model
        ? String(trip.stock.model).toUpperCase().split(/[、,，+/＋]/).map((s) => s.trim()).filter(Boolean)
        : [];
      if (!models.length) unrecordedStock += 1;
      for (const m of new Set(models)) stockCounts.set(m, (stockCounts.get(m) || 0) + 1);
    }

    for (const f of this.features) {
      if (f && !f.isUnopened && f.intervals.length) {
        const lk = `${f.layer}:${f.name}`;
        const entry = byLine.get(lk);
        if (entry) {
          for (const iv of f.intervals) {
            entry.available.add(pieceEdgeKey(f.name, f.layer, this.stations[iv.fromId].name, this.stations[iv.toId].name));
          }
        }
      }
    }

    const lines = Array.from(byLine.values()).map((e) => {
      let overlap = 0;
      for (const pk of e.unique) if (e.available.has(pk)) overlap += 1;
      const completion = e.available.size ? Math.round((overlap / e.available.size) * 10000) / 10000 : null;
      return {
        id: e.id,
        name: e.name,
        kind: e.kind,
        rides: e.rides,
        km: Math.round(e.km * 10) / 10,
        completion,
      };
    });
    lines.sort((a, b) => (b.km !== a.km ? b.km - a.km : a.name.localeCompare(b.name, "zh-Hans-CN")));
    const stock = Array.from(stockCounts.entries())
      .map(([model, c]) => ({ model, count: c }))
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.model.localeCompare(b.model)));

    return {
      count,
      stations: visitedStations.size,
      partial,
      estimated,
      archived,
      totalKm: Math.round(totalKm * 10) / 10,
      uniqueKm: Math.round(uniqueKm * 10) / 10,
      unrecordedStock,
      lines,
      stock,
    };
  }
}
