/**
 * Data models and Swift Archive v1 JSON compatibility for 《铁道纪行》 PWA.
 *
 * Strictly compatible with RailJournal/Journey.swift, Footprints.swift,
 * RollingStock.swift, and WindowsApp/backend/models.py:
 * - Swift JSONEncoder default Date epoch (2001-01-01T00:00:00Z)
 * - CGPoint encoded as 2-element arrays [x, y]
 * - Uppercase UUID strings
 * - SavedTrack.Piece little-endian Int32 polyline encoding with moveTo LSB flag
 * - Archive.shapes geometry deduplication pool
 * - Archive.removed tombstones and 30-day Archive.recovery
 * - Timezone-independent Beijing time (UTC+8) calculations
 */

export const APPLE_EPOCH_OFFSET = 978307200.0; // seconds between 1970-01-01 and 2001-01-01 UTC
export const BEIJING_OFFSET_MS = 8 * 3600 * 1000;
export const MAX_EPOCH_MAG = 32_000_000_000.0;
export const UNIT_SEP = "\x1f";
export const RECOVERY_KEEP_MS = 30 * 86400 * 1000;

export const Track = Object.freeze({
  CONVENTIONAL: 0,
  HIGH_SPEED: 1,
  INTERCITY: 2,
});

export const TRACK_LABELS = Object.freeze({
  [Track.CONVENTIONAL]: "普速",
  [Track.HIGH_SPEED]: "高铁",
  [Track.INTERCITY]: "城际",
});

export const TRACK_DISPLAY_ORDER = Object.freeze([
  Track.HIGH_SPEED,
  Track.CONVENTIONAL,
  Track.INTERCITY,
]);

export const PRECISION_VALUES = Object.freeze(["年月日", "年月", "年份"]);

const STATION_WS_RE = /[\s\u3000]+/g;

export class JournalError extends Error {
  constructor(message) {
    super(message);
    this.name = "JournalError";
  }
}

export function cleanText(text) {
  return (text == null ? "" : String(text)).trim();
}

export function stationKey(name) {
  const s = cleanText(name).replace(STATION_WS_RE, "");
  return s.endsWith("站") && s.length > 1 ? s.slice(0, -1) : s;
}

export function cleanStationName(name) {
  return cleanText(name).replace(STATION_WS_RE, "");
}

export function newUuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID().toUpperCase();
  }
  const hex = [];
  for (let i = 0; i < 16; i += 1) {
    hex.push(Math.floor(Math.random() * 256));
  }
  hex[6] = (hex[6] & 0x0f) | 0x40;
  hex[8] = (hex[8] & 0x3f) | 0x80;
  const h = hex.map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function normalizeUuid(value) {
  if (value == null || value === "") return newUuid();
  const s = String(value).trim();
  if (!UUID_RE.test(s)) throw new JournalError(`标识格式无效：${s}`);
  return s.toUpperCase();
}

export function normalizeTrainCode(input) {
  if (!input) return "";
  let value = "";
  for (const ch of String(input)) {
    const code = ch.charCodeAt(0);
    let c = ch;
    if (code >= 0xff01 && code <= 0xff5e) {
      c = String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      c = " ";
    }
    if (/\s/.test(c) || c === "次") continue;
    value += c.toUpperCase();
  }
  const parts = value.split("/");
  if (!parts.length || !parts[0]) return "";
  const first = parts[0];
  const out = [first];
  for (let i = 1; i < parts.length; i += 1) {
    const s = parts[i];
    if (s && /^\d+$/.test(s) && s.length < first.length) {
      out.push(first.slice(0, first.length - s.length) + s);
    } else {
      out.push(s);
    }
  }
  return out.join("/");
}

/**
 * Parse Swift JSONEncoder Date (Apple ref float/int seconds since 2001-01-01Z)
 * or ISO-8601 string into Unix milliseconds (UTC).
 */
export function parseSwiftDateMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const unixSec = value + APPLE_EPOCH_OFFSET;
    if (!Number.isFinite(unixSec) || Math.abs(unixSec) > MAX_EPOCH_MAG) {
      throw new JournalError("日期超出支持范围。");
    }
    return Math.round(unixSec * 1000);
  }
  if (typeof value === "string") {
    let s = value.trim();
    if (!s) throw new JournalError("日期格式无效。");
    if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
      s = s.replace(" ", "T") + "+08:00";
    }
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) throw new JournalError("日期格式无效。");
    return ms;
  }
  throw new JournalError("日期格式无效。");
}

export function toSwiftDate(unixMs) {
  return unixMs / 1000 - APPLE_EPOCH_OFFSET;
}

function swiftDoubleStr(v) {
  const n = Number(v);
  if (Number.isFinite(n) && Number.isInteger(n)) {
    return `${n}.0`;
  }
  return String(n);
}

export const RailTime = Object.freeze({
  components(unixMs) {
    const d = new Date(unixMs + BEIJING_OFFSET_MS);
    return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
  },
  startOfDay(unixMs) {
    const [y, m, day] = RailTime.components(unixMs);
    return Date.UTC(y, m - 1, day) - BEIJING_OFFSET_MS;
  },
  todayStart() {
    return RailTime.startOfDay(Date.now());
  },
  addDays(days, unixMs) {
    const [y, m, day] = RailTime.components(unixMs);
    return Date.UTC(y, m - 1, day + days) - BEIJING_OFFSET_MS;
  },
  daysBetween(startMs, endMs) {
    const a = RailTime.startOfDay(startMs);
    const b = RailTime.startOfDay(endMs);
    return Math.round((b - a) / 86400_000);
  },
  lastDayOfMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  },
  label(unixMs, precision = "年月日") {
    const [y, m, d] = RailTime.components(unixMs);
    if (precision === "年月日") {
      return `${String(y).padStart(4, "0")}.${String(m).padStart(2, "0")}.${String(d).padStart(2, "0")}`;
    }
    if (precision === "年月") {
      return `${y} 年 ${m} 月`;
    }
    return `${y} 年`;
  },
  clock(minutes) {
    if (minutes == null || !Number.isFinite(minutes)) return "--:--";
    const m = ((Math.trunc(minutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  },
  dayKey(unixMs) {
    const [y, m, d] = RailTime.components(unixMs);
    return y * 10000 + m * 100 + d;
  },
  fromDayKey(key) {
    const k = Math.trunc(key);
    const y = Math.floor(k / 10000);
    const m = Math.floor(k / 100) % 100;
    const d = k % 100;
    return Date.UTC(y, m - 1, d) - BEIJING_OFFSET_MS;
  },
  dateLabel(key) {
    const k = Math.trunc(key);
    const y = Math.floor(k / 10000);
    const m = Math.floor(k / 100) % 100;
    const d = k % 100;
    return `${String(y).padStart(4, "0")}.${String(m).padStart(2, "0")}.${String(d).padStart(2, "0")}`;
  },
  parseYmd(text) {
    const parts = String(text || "").trim().replace(/[./]/g, "-").split("-").filter(Boolean);
    if (!parts.length) return RailTime.todayStart();
    const y = parseInt(parts[0], 10);
    if (!Number.isFinite(y)) return RailTime.todayStart();
    if (parts.length === 1) return Date.UTC(y, 0, 1) - BEIJING_OFFSET_MS;
    const m = parseInt(parts[1], 10);
    if (parts.length === 2) return Date.UTC(y, m - 1, 1) - BEIJING_OFFSET_MS;
    const d = parseInt(parts[2], 10);
    return Date.UTC(y, m - 1, d) - BEIJING_OFFSET_MS;
  },
  toYmd(unixMs) {
    const [y, m, d] = RailTime.components(unixMs);
    return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  },
  travelWindowBounds(dayMs, precision = "年月日") {
    const [y, m, d] = RailTime.components(dayMs);
    if (precision === "年月日") {
      const k = y * 10000 + m * 100 + d;
      return [k, k];
    }
    if (precision === "年月") {
      return [y * 10000 + m * 100 + 1, y * 10000 + m * 100 + RailTime.lastDayOfMonth(y, m)];
    }
    return [y * 10000 + 101, y * 10000 + 1231];
  },
});

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(arr).toString("base64");
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  if (!b64) return new Uint8Array(0);
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Encode list of polylines ([[[x, y], ...], ...]) into Swift SavedTrack.Piece.points bytes.
 */
export function encodePolylines(polylines) {
  let count = 0;
  for (const poly of polylines) count += poly.length;
  const buf = new ArrayBuffer(count * 8);
  const dv = new DataView(buf);
  let off = 0;
  for (const poly of polylines) {
    for (let i = 0; i < poly.length; i += 1) {
      const ix = Math.round(poly[i][0] * 100);
      const iy = Math.round(poly[i][1] * 100);
      const flag = i === 0 ? 1 : 0;
      // Arithmetic equivalent to Swift Int32(ix)*2 + flag (works for negative coordinates too)
      dv.setInt32(off, (ix * 2 + flag) | 0, true);
      dv.setInt32(off + 4, iy | 0, true);
      off += 8;
    }
  }
  return new Uint8Array(buf);
}

/**
 * Decode Swift SavedTrack.Piece.points bytes into list of polylines.
 */
export function decodePolylines(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (!arr.length || arr.length % 8 !== 0) return [];
  const dv = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  const polys = [];
  let cur = null;
  for (let i = 0; i < arr.length; i += 8) {
    const xEnc = dv.getInt32(i, true);
    const yEnc = dv.getInt32(i + 4, true);
    const pt = [(xEnc >> 1) / 100, yEnc / 100];
    const isMove = (xEnc & 1) === 1 || i === 0;
    if (isMove) {
      if (cur && cur.length) polys.push(cur);
      cur = [pt];
    } else if (cur) {
      cur.push(pt);
    }
  }
  if (cur && cur.length) polys.push(cur);
  return polys;
}

export function polylineLength(polylines) {
  let km = 0;
  for (const poly of polylines) {
    for (let i = 1; i < poly.length; i += 1) {
      km += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    }
  }
  return km;
}

export function pieceEdgeKey(name, kindInt, a, b) {
  const left = a <= b ? a : b;
  const right = a <= b ? b : a;
  return `${kindInt}:${name}|${left}|${right}`;
}

export function legPairKey(a, b) {
  const ka = stationKey(a?.name || a);
  const kb = stationKey(b?.name || b);
  return ka <= kb ? `${ka}${UNIT_SEP}${kb}` : `${kb}${UNIT_SEP}${ka}`;
}

export function parsePoint(value) {
  if (value == null) return null;
  if (Array.isArray(value) && value.length === 2) {
    const x = Number(value[0]);
    const y = Number(value[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new JournalError("车站坐标格式无效。");
    return [x, y];
  }
  if (typeof value === "object" && "x" in value && "y" in value) {
    const x = Number(value.x);
    const y = Number(value.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new JournalError("车站坐标格式无效。");
    return [x, y];
  }
  throw new JournalError("车站坐标格式无效。");
}

export function normalizeStop(raw) {
  if (typeof raw === "string") return { name: raw, pin: null };
  return {
    name: raw?.name != null ? String(raw.name) : "",
    pin: parsePoint(raw?.pin ?? null),
  };
}

export function stockModels(stock) {
  if (!stock || !stock.model) return [];
  return String(stock.model)
    .toUpperCase()
    .split(/[、,，+/＋]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isStockEmpty(stock) {
  if (!stock) return true;
  return [
    stock.model,
    stock.units,
    stock.formation,
    stock.locomotive,
    stock.operatorName,
    stock.owner,
    stock.notes,
  ].every((v) => !cleanText(v));
}

export function normalizeStock(raw) {
  if (!raw || typeof raw !== "object") return null;
  const s = {
    model: cleanText(raw.model),
    units: cleanText(raw.units),
    formation: cleanText(raw.formation),
    locomotive: cleanText(raw.locomotive),
    operatorName: cleanText(raw.operatorName ?? raw.operator ?? ""),
    owner: cleanText(raw.owner),
    notes: cleanText(raw.notes),
    source: cleanText(raw.source) || "手动填写",
    serviceDay: raw.serviceDay != null && raw.serviceDay !== "" ? Math.trunc(Number(raw.serviceDay)) : null,
  };
  return isStockEmpty(s) ? null : s;
}

export function makePieceKey(p) {
  return pieceEdgeKey(p.name, p.kind, p.a, p.b);
}

export function makePieceLineKey(p) {
  return `${p.kind}:${p.name}`;
}

export function normalizePiece(p) {
  let bytes;
  if (typeof p.pointsB64 === "string" && p.pointsB64.length) {
    bytes = base64ToBytes(p.pointsB64);
  } else if (typeof p.points === "string" && p.points.length) {
    bytes = base64ToBytes(p.points);
  } else if (p.points instanceof Uint8Array) {
    bytes = p.points.slice();
  } else {
    bytes = new Uint8Array(p.points || 0);
  }
  return {
    name: String(p.name || ""),
    kind: Math.trunc(Number(p.kind ?? 0)),
    a: String(p.a || ""),
    b: String(p.b || ""),
    pointsB64: bytesToBase64(bytes),
    shapeIndex: p.shapeIndex != null ? Math.trunc(Number(p.shapeIndex)) : null,
  };
}

export function piecePolylines(p) {
  if (!p?.pointsB64) return [];
  return decodePolylines(base64ToBytes(p.pointsB64));
}

export function pieceLength(p) {
  return polylineLength(piecePolylines(p));
}

export function normalizeSavedTrack(raw) {
  if (!raw || typeof raw !== "object") return null;
  const pieces = Array.isArray(raw.pieces) ? raw.pieces.map(normalizePiece) : [];
  return {
    stamp: String(raw.stamp || ""),
    atlas: String(raw.atlas || ""),
    pieces,
    complete: Boolean(raw.complete),
    routeName: raw.routeName != null ? String(raw.routeName) : null,
  };
}

export function journeyStops(j) {
  return [j.origin, ...(j.via || []), j.destination];
}

export function journeyRoutingKind(j) {
  if (j.kind != null) return j.kind;
  const t = cleanText(j.train).toUpperCase();
  if (!t) return null;
  const first = t[0];
  if (first === "G" || first === "D" || first === "C") return Track.HIGH_SPEED;
  if (first === "S") return Track.INTERCITY;
  if ("KTZLY".includes(first) || /^\d/.test(first)) return Track.CONVENTIONAL;
  return null;
}

export function journeyTrackStamp(j) {
  const choices = Object.entries(j.routeChoices || {})
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join(";");
  const keys = journeyStops(j)
    .map((s) => {
      const k = stationKey(s.name);
      return s.pin ? `${k}@${swiftDoubleStr(s.pin[0])}/${swiftDoubleStr(s.pin[1])}` : k;
    })
    .join("|");
  return [
    keys,
    j.train || "",
    journeyDayText(j),
    choices,
    j.kind != null ? String(j.kind) : "-1",
    String(j.scheduleStamp ?? 0),
    String(j.serviceOriginDay ?? 0),
  ].join("~");
}

export function journeyFrozen(j) {
  if (!j?.savedTrack) return null;
  return j.savedTrack.stamp === journeyTrackStamp(j) ? j.savedTrack : null;
}

export function journeyRecordedKm(j) {
  const raw = cleanText(j.rideKm);
  if (!raw) return null;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 && v <= 100000 ? v : null;
}

export function journeyDayText(j) {
  const lbl = RailTime.label(j.travelDay, j.precision || "年月日");
  return j.approximate ? `约 ${lbl}` : lbl;
}

export function journeyYear(j) {
  return String(RailTime.components(j.travelDay)[0]);
}

export function journeyProblem(j) {
  if (!cleanText(j.origin?.name) || !cleanText(j.destination?.name)) {
    return "请填写出发站和到达站。";
  }
  const stops = journeyStops(j);
  for (let i = 1; i < stops.length; i += 1) {
    if (stationKey(stops[i - 1].name) === stationKey(stops[i].name)) {
      return "相邻两站不能相同。";
    }
  }
  if (!PRECISION_VALUES.includes(j.precision)) {
    return "日期精度无效。";
  }
  if (j.precision === "年月日") {
    if (j.departure != null && (j.departure < 0 || j.departure >= 1440)) {
      return "出发时刻超出范围。";
    }
    if (j.arrival != null && (j.arrival < 0 || j.arrival >= 1440)) {
      return "到达时刻超出范围。";
    }
    if (j.arrivalDay != null) {
      const dd = RailTime.daysBetween(j.travelDay, j.arrivalDay);
      if (dd < 0 || dd > 14) return "到达日期超出合理范围。";
      if (dd === 0 && j.departure != null && j.arrival != null && j.arrival <= j.departure) {
        return "同日到达时刻需晚于出发时刻。";
      }
    }
  }
  return null;
}

export function prepareJourney(raw, { touchModified = false } = {}) {
  const precision = PRECISION_VALUES.includes(raw.precision) ? raw.precision : "年月日";
  const approximate = Boolean(raw.approximate);
  const travelDayRaw = typeof raw.travelDay === "number" ? raw.travelDay : RailTime.todayStart();
  let travelDay;
  let arrivalDay = null;
  let departure = null;
  let arrival = null;
  if (precision !== "年月日") {
    const [y, m] = RailTime.components(travelDayRaw);
    travelDay = Date.UTC(y, precision === "年月" ? m - 1 : 0, 1) - BEIJING_OFFSET_MS;
  } else {
    travelDay = RailTime.startOfDay(travelDayRaw);
    departure = raw.departure != null ? Math.trunc(Number(raw.departure)) : null;
    arrival = raw.arrival != null ? Math.trunc(Number(raw.arrival)) : null;
    if (raw.arrivalDay != null) {
      arrivalDay = RailTime.startOfDay(raw.arrivalDay);
    } else if (departure != null && arrival != null) {
      arrivalDay = arrival < departure ? RailTime.addDays(1, travelDay) : travelDay;
    }
  }
  const via = (raw.via || [])
    .map(normalizeStop)
    .filter((s) => cleanText(s.name).length > 0);
  const routeChoices = raw.routeChoices && typeof raw.routeChoices === "object"
    ? Object.fromEntries(Object.entries(raw.routeChoices).filter(([, v]) => v != null && v !== ""))
    : null;
  const stock = normalizeStock(raw.stock);
  const out = {
    id: normalizeUuid(raw.id),
    train: cleanText(raw.train),
    kind: raw.kind != null && raw.kind !== "" ? Math.trunc(Number(raw.kind)) : null,
    origin: normalizeStop(raw.origin),
    destination: normalizeStop(raw.destination),
    via,
    travelDay,
    precision,
    approximate,
    departure,
    arrival,
    arrivalDay,
    discontinued: Boolean(raw.discontinued),
    seat: cleanText(raw.seat),
    fare: cleanText(raw.fare),
    rideKm: cleanText(raw.rideKm),
    memo: cleanText(raw.memo),
    routeChoices: routeChoices && Object.keys(routeChoices).length ? routeChoices : null,
    scheduleStamp: raw.scheduleStamp != null && raw.scheduleStamp !== "" ? Math.trunc(Number(raw.scheduleStamp)) : null,
    serviceOriginDay: raw.serviceOriginDay != null && raw.serviceOriginDay !== "" ? Math.trunc(Number(raw.serviceOriginDay)) : null,
    stock,
    savedTrack: normalizeSavedTrack(raw.savedTrack),
    modified: touchModified
      ? Date.now()
      : (typeof raw.modified === "number" && Number.isFinite(raw.modified) ? raw.modified : Date.now()),
  };
  return out;
}

export function compareJourneysNewest(a, b) {
  if (a.travelDay !== b.travelDay) return b.travelDay - a.travelDay;
  const da = a.departure ?? -1;
  const db = b.departure ?? -1;
  if (da !== db) return db - da;
  return (b.modified ?? 0) - (a.modified ?? 0);
}

export function journeyMatches(j, query) {
  const q = cleanText(query).toLowerCase();
  if (!q) return true;
  const fields = [
    j.train,
    journeyDayText(j),
    j.seat,
    j.memo,
    j.kind != null ? TRACK_LABELS[j.kind] || "" : "",
    j.discontinued ? "已停运" : "",
    ...journeyStops(j).map((s) => s.name),
    j.stock?.model || "",
    j.stock?.units || "",
    j.stock?.locomotive || "",
  ];
  return fields.some((f) => String(f || "").toLowerCase().includes(q));
}

export function findDuplicateTicket(items, candidate) {
  const cDay = RailTime.dayKey(candidate.travelDay);
  const cOrig = stationKey(candidate.origin?.name);
  const cDest = stationKey(candidate.destination?.name);
  const cTrain = normalizeTrainCode(candidate.train);
  return items.find((item) => {
    if (candidate.id && item.id === candidate.id) return false;
    if (RailTime.dayKey(item.travelDay) !== cDay) return false;
    if (stationKey(item.origin?.name) !== cOrig) return false;
    if (stationKey(item.destination?.name) !== cDest) return false;
    const iTrain = normalizeTrainCode(item.train);
    if (cTrain && iTrain && cTrain !== iTrain) return false;
    if (candidate.departure != null && item.departure != null && Math.abs(candidate.departure - item.departure) > 5) {
      return false;
    }
    return true;
  }) || null;
}

function stopToSwiftDict(s) {
  const out = { name: s.name };
  if (s.pin) out.pin = [s.pin[0], s.pin[1]];
  return out;
}

function stockToSwiftDict(s) {
  return {
    model: s.model || "",
    units: s.units || "",
    formation: s.formation || "",
    locomotive: s.locomotive || "",
    operator: s.operatorName || "",
    owner: s.owner || "",
    notes: s.notes || "",
    source: s.source || "手动填写",
    ...(s.serviceDay != null ? { serviceDay: s.serviceDay } : {}),
  };
}

export function journeyToSwiftDict(j, poolMap = null, shapesList = null) {
  const out = {
    id: j.id,
    origin: stopToSwiftDict(j.origin),
    destination: stopToSwiftDict(j.destination),
    via: (j.via || []).map(stopToSwiftDict),
    train: j.train || "",
    travelDay: toSwiftDate(j.travelDay),
    precision: j.precision || "年月日",
    approximate: Boolean(j.approximate),
    discontinued: Boolean(j.discontinued),
    seat: j.seat || "",
    fare: j.fare || "",
    memo: j.memo || "",
    modified: toSwiftDate(j.modified || Date.now()),
  };
  if (j.kind != null) out.kind = j.kind;
  if (j.departure != null) out.departure = j.departure;
  if (j.arrival != null) out.arrival = j.arrival;
  if (j.arrivalDay != null) out.arrivalDay = toSwiftDate(j.arrivalDay);
  if (j.rideKm) out.rideKm = j.rideKm;
  if (j.routeChoices && Object.keys(j.routeChoices).length) out.routeChoices = { ...j.routeChoices };
  if (j.scheduleStamp != null) out.scheduleStamp = j.scheduleStamp;
  if (j.serviceOriginDay != null) out.serviceOriginDay = j.serviceOriginDay;
  if (j.stock && !isStockEmpty(j.stock)) out.stock = stockToSwiftDict(j.stock);
  if (j.savedTrack && j.savedTrack.pieces?.length) {
    const pieces = j.savedTrack.pieces.map((p) => {
      const b64 = p.pointsB64 || "";
      if (poolMap && shapesList) {
        let idx = poolMap.get(b64);
        if (idx === undefined) {
          idx = shapesList.length;
          poolMap.set(b64, idx);
          shapesList.push(b64);
        }
        return {
          name: p.name,
          kind: p.kind,
          a: p.a,
          b: p.b,
          points: "",
          shapeIndex: idx,
        };
      }
      return {
        name: p.name,
        kind: p.kind,
        a: p.a,
        b: p.b,
        points: b64,
      };
    });
    out.savedTrack = {
      stamp: j.savedTrack.stamp,
      atlas: j.savedTrack.atlas,
      pieces,
      complete: Boolean(j.savedTrack.complete),
      ...(j.savedTrack.routeName != null ? { routeName: j.savedTrack.routeName } : {}),
    };
  }
  return out;
}

export function journeyFromSwiftDict(d, pool = []) {
  if (!d || typeof d !== "object") throw new JournalError("车票记录格式无效。");
  let savedTrack = null;
  if (d.savedTrack && typeof d.savedTrack === "object") {
    const rawPieces = Array.isArray(d.savedTrack.pieces) ? d.savedTrack.pieces : [];
    const pieces = rawPieces.map((p) => {
      let b64 = p.points || "";
      if (p.shapeIndex != null) {
        const ref = Math.trunc(Number(p.shapeIndex));
        if (ref < 0 || ref >= pool.length) {
          throw new JournalError("备份中的轨道索引缺失。");
        }
        b64 = pool[ref];
      }
      const rawBytes = base64ToBytes(b64);
      if (rawBytes.length < 16 || rawBytes.length % 8 !== 0) {
        throw new JournalError("备份中的轨道线位已损坏。");
      }
      return {
        name: String(p.name || ""),
        kind: Math.trunc(Number(p.kind ?? 0)),
        a: String(p.a || ""),
        b: String(p.b || ""),
        pointsB64: b64,
        shapeIndex: null,
      };
    });
    savedTrack = {
      stamp: String(d.savedTrack.stamp || ""),
      atlas: String(d.savedTrack.atlas || ""),
      pieces,
      complete: Boolean(d.savedTrack.complete),
      routeName: d.savedTrack.routeName != null ? String(d.savedTrack.routeName) : null,
    };
  }
  const j = prepareJourney({
    id: d.id,
    origin: d.origin,
    destination: d.destination,
    via: d.via || [],
    train: d.train || "",
    kind: d.kind,
    travelDay: parseSwiftDateMs(d.travelDay),
    precision: d.precision || "年月日",
    approximate: Boolean(d.approximate),
    departure: d.departure,
    arrival: d.arrival,
    arrivalDay: d.arrivalDay != null ? parseSwiftDateMs(d.arrivalDay) : null,
    discontinued: Boolean(d.discontinued),
    seat: d.seat || "",
    fare: d.fare || "",
    rideKm: d.rideKm || "",
    memo: d.memo || "",
    routeChoices: d.routeChoices || null,
    scheduleStamp: d.scheduleStamp,
    serviceOriginDay: d.serviceOriginDay,
    stock: d.stock || null,
    savedTrack,
    modified: d.modified != null ? parseSwiftDateMs(d.modified) : Date.now(),
  });
  const problem = journeyProblem(j);
  if (problem) throw new JournalError(`备份有误。${problem}`);
  return j;
}

export function journeyFromUiDict(d) {
  const travelDay = d.travelDayStr
    ? RailTime.parseYmd(d.travelDayStr)
    : (typeof d.travelDay === "number" ? d.travelDay : RailTime.todayStart());
  const arrivalDay = d.arrivalDayStr
    ? RailTime.parseYmd(d.arrivalDayStr)
    : (typeof d.arrivalDay === "number" ? d.arrivalDay : null);
  return prepareJourney({
    ...d,
    travelDay,
    arrivalDay,
    kind: d.kind === "" || d.kind == null ? null : Number(d.kind),
    departure: d.departure === "" || d.departure == null ? null : Number(d.departure),
    arrival: d.arrival === "" || d.arrival == null ? null : Number(d.arrival),
  });
}

export function journeyToUiDict(j, routing = null) {
  const track = routing ? routing.savedTrack(j) : j.savedTrack;
  const legs = routing ? routing.legs(j) : [];
  const matched = legs.filter((lg) => lg.selected != null).length;
  return {
    ...j,
    dayText: journeyDayText(j),
    year: journeyYear(j),
    travelDayStr: RailTime.toYmd(j.travelDay),
    arrivalDayStr: j.arrivalDay != null ? RailTime.toYmd(j.arrivalDay) : "",
    departureText: RailTime.clock(j.departure),
    arrivalText: RailTime.clock(j.arrival),
    kindLabel: j.kind != null ? TRACK_LABELS[j.kind] || "" : "",
    stationCount: new Set(journeyStops(j).map((s) => stationKey(s.name)).filter(Boolean)).size,
    matchedLegs: routing ? matched : (track?.complete ? 1 : 0),
    totalLegs: routing ? legs.length : 1,
    complete: track ? Boolean(track.complete) : false,
    routeName: track?.routeName || null,
    isFuture: RailTime.startOfDay(j.travelDay) > RailTime.todayStart(),
  };
}

/**
 * Encode Archive v1 JSON matching Swift JSONEncoder format strictly.
 * Supports Swift Dictionary alternating array format for removed: [uuid, date, ...].
 */
export function encodeArchiveV1(journeys, { removed = null, recovery = null, poolShapes = true } = {}) {
  const sorted = [...journeys].sort(compareJourneysNewest);
  const poolMap = poolShapes ? new Map() : null;
  const shapesList = poolShapes ? [] : null;
  const payload = {
    version: 1,
    journeys: sorted.map((j) => journeyToSwiftDict(j, poolMap, shapesList)),
  };
  if (poolShapes && shapesList.length) {
    payload.shapes = shapesList;
  }
  if (removed && Object.keys(removed).length) {
    const arr = [];
    for (const [id, ms] of Object.entries(removed)) {
      arr.push(normalizeUuid(id), toSwiftDate(ms));
    }
    payload.removed = arr;
  }
  if (recovery && recovery.length) {
    payload.recovery = recovery.map((r) => ({
      date: toSwiftDate(r.date),
      ticket: journeyToSwiftDict(r.ticket, poolMap, shapesList),
    }));
  }
  return JSON.stringify(payload);
}

/**
 * Parse and strictly validate Swift Archive v1 JSON (supports both alternating array
 * and object dictionary forms for Archive.removed).
 */
export function decodeAndValidateArchiveV1(input) {
  let payload = input;
  if (typeof input === "string") {
    try {
      payload = JSON.parse(input);
    } catch {
      throw new JournalError("备份文件不是有效的 JSON 格式。");
    }
  }
  if (!payload || typeof payload !== "object" || Math.trunc(Number(payload.version ?? -1)) !== 1) {
    throw new JournalError("备份版本不兼容，请先更新应用。");
  }
  const pool = Array.isArray(payload.shapes) ? payload.shapes : [];
  const rawJourneys = Array.isArray(payload.journeys) ? payload.journeys : [];
  const seen = new Set();
  const journeys = [];
  for (const item of rawJourneys) {
    const j = journeyFromSwiftDict(item, pool);
    if (seen.has(j.id)) {
      throw new JournalError("备份存在重复标识，未导入任何车票。");
    }
    seen.add(j.id);
    if (Math.abs(j.modified / 1000) >= MAX_EPOCH_MAG) {
      throw new JournalError("车票修改或删除标记无效。");
    }
    journeys.push(j);
  }
  const removed = {};
  if (Array.isArray(payload.removed)) {
    for (let i = 0; i + 1 < payload.removed.length; i += 2) {
      const id = normalizeUuid(payload.removed[i]);
      const ms = parseSwiftDateMs(payload.removed[i + 1]);
      if (Math.abs(ms / 1000) >= MAX_EPOCH_MAG) {
        throw new JournalError("车票修改或删除标记无效。");
      }
      removed[id] = ms;
    }
  } else if (payload.removed && typeof payload.removed === "object") {
    for (const [k, v] of Object.entries(payload.removed)) {
      const id = normalizeUuid(k);
      const ms = parseSwiftDateMs(v);
      if (Math.abs(ms / 1000) >= MAX_EPOCH_MAG) {
        throw new JournalError("车票修改或删除标记无效。");
      }
      removed[id] = ms;
    }
  }
  for (const id of Object.keys(removed)) {
    if (seen.has(id)) {
      throw new JournalError("车票修改或删除标记无效。");
    }
  }
  const recovery = [];
  if (Array.isArray(payload.recovery)) {
    for (const rec of payload.recovery) {
      if (rec && rec.ticket && rec.date != null) {
        recovery.push({
          date: parseSwiftDateMs(rec.date),
          ticket: journeyFromSwiftDict(rec.ticket, pool),
        });
      }
    }
  }
  journeys.sort(compareJourneysNewest);
  return { version: 1, journeys, removed, recovery };
}
