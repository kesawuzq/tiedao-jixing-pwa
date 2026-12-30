/**
 * Pure-JS railway ticket OCR text parser for 《铁道纪行》 PWA.
 *
 * Faithfully ports WindowsApp/backend/ocr_service.py (TicketRecognition.swift):
 * - Drops sensitive privacy lines (ID numbers, order numbers, print timestamps)
 * - Handles old paper tickets with inter-character spaces ("广 州 南 站")
 * - Supports pure 4-digit trains (e.g. "6025") and alpha trains ("G79", "K842/K843")
 * - Verifies against sharded TimetableEngine to fill via stops & mileage when uniquely matched
 * - Detects duplicate tickets already saved in the Wallet
 */

import {
  RailTime,
  findDuplicateTicket,
  journeyRoutingKind,
  normalizeTrainCode,
  prepareJourney,
  stationKey,
} from "./models.js";

const DROP_KEYWORDS = [
  "身份证", "证件号码", "订单号", "票号",
  "购票日期", "开票日期", "打印时间", "购票时间", "退票时间",
];
const STATION_PREFIX_RE = /^(出发站|到达站|发站|到站|始发站|终到站|出发|到达|乘车站|车次|次|从|至)/;
const TRAIN_ALPHA_RE = /(?<![A-Z0-9])([GDCZTKYSPLJ][ \t]*\d{1,5}(?:[ \t]*\/[ \t]*[GDCZTKYSPLJ]?\d{1,5})?)(?![A-Z0-9])/;
const TRAIN_NUM_RE = /(?:车次[:：]?|站[ \t]*|^|\n)([1-9]\d{3})(?=次|[\u4e00-\u9fff]{2,6}站|$|\n)/;
const DATE_RE = /(?<!\d)((?:19|20)\d\d)[ \t]*[年./-][ \t]*(\d{1,2})[ \t]*[月./-][ \t]*(\d{1,2})(?:日|号)?(?!\d)/g;
const CLOCK_RE = /(?<!\d)([01]?\d|2[0-3])[ \t]*[:时][ \t]*([0-5]\d)(?!\d)[ \t]*(分)?[ \t]*(开车|开|出发|到达|到)?/g;
const FARE_SYM_RE = /(?:¥|￥|票价[:：]?|RMB)[ \t]*(\d{1,5}(?:\.\d{1,2})?)(?![\d.])/;
const FARE_YUAN_RE = /(?<![\d.])(\d{1,5}(?:\.\d{1,2})?)[ \t]*元/;
const SEAT_CLASS_RE = /(商务座|特等座|一等座|二等座|一等卧|二等卧|高级软卧|高级动卧|软卧|硬卧|动卧|软座|硬座|无座|站票)/;
const CAR_RE = /(?<!\d)(\d{1,2})[ \t]*车(?!次)/;
const SEAT_AFTER_CAR_RE = /(?:\d车厢?|座位号?[:：]?|席位[:：]?)(\d{1,3}[A-F]?号?(?:上铺|中铺|下铺)?)(?!\d)/;
const SEAT_STANDALONE_RE = /(?<!\d)(\d{1,3}[A-F]号?|\d{1,3}号(?:上铺|中铺|下铺)?)(?!\d)/;
const HAN_STATION_RE = /[\u4e00-\u9fff·]{1,15}站/g;
const HAN_TOKEN_RE = /[\u4e00-\u9fff·]{1,17}/g;
const RAW_STATION_RE = /(?:^|\n|→|至|[A-Z]\d{1,5}|:)([\u4e00-\u9fff]{2,9})站(?=\n|$|→|[A-Z]\d|至)/g;
const RAW_BAD_STATIONS = new Set(["检票", "进", "到达", "出发", "始发", "终到", "乘车"]);

function toHalfwidthUpper(text) {
  let out = "";
  for (const ch of String(text || "")) {
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else if (code === 0x3000) out += " ";
    else out += ch;
  }
  return out.toUpperCase().trim();
}

function hasStation(routing, key) {
  if (!key || !routing) return false;
  if (routing.index.has(key)) return true;
  const alias = routing.stationAliases?.[key];
  return Boolean(alias && routing.index.has(alias));
}

function extractStations(lines, compact, routing) {
  const names = [];
  for (const line of lines) {
    const joined = line.replace(/\s+/g, "");
    const parts = [];
    for (const m of joined.matchAll(HAN_STATION_RE)) {
      const k = stationKey(m[0]);
      if (hasStation(routing, k)) parts.push(k);
    }
    if (parts.length === 2) {
      return parts;
    }
    if (parts.length === 1 && joined.endsWith("站") && !joined.includes("车次")) {
      if (!names.includes(parts[0])) names.push(parts[0]);
      if (new Set(names).size >= 2) break;
      continue;
    }

    const normalized = line.replace(/\s+(?=站)/g, "");
    const tokens = Array.from(normalized.matchAll(HAN_TOKEN_RE), (m) => m[0]);
    for (const raw of tokens) {
      const cleaned = raw.replace(STATION_PREFIX_RE, "");
      const key = stationKey(cleaned);
      if (hasStation(routing, key)) {
        names.push(key);
      } else {
        // Greedy longest match inside glued Chinese string (e.g. "广州南站深圳北站")
        let pos = 0;
        while (pos < cleaned.length) {
          let matched = null;
          for (let end = Math.min(cleaned.length, pos + 8); end > pos + 1; end -= 1) {
            const cand = stationKey(cleaned.slice(pos, end));
            if (hasStation(routing, cand)) {
              matched = [cand, end];
              break;
            }
          }
          if (matched) {
            names.push(matched[0]);
            pos = matched[1];
          } else {
            pos += 1;
          }
        }
      }
    }
    if (tokens.length >= 2) {
      const merged = stationKey(tokens.join(""));
      if (hasStation(routing, merged)) names.push(merged);
    }
    if (new Set(names).size >= 2) break;
  }

  const dedup = [];
  const seen = new Set();
  for (const n of names) {
    if (!seen.has(n)) {
      seen.add(n);
      dedup.push(n);
    }
  }
  if (!dedup.length) {
    const raw = [];
    for (const m of compact.matchAll(RAW_STATION_RE)) {
      if (!RAW_BAD_STATIONS.has(m[1])) raw.push(m[1]);
    }
    if (raw.length === 2) return raw;
  }
  return dedup;
}

export async function parseTicketLines(sourceLines, routing, timetable = null, existingJourneys = []) {
  const lines = (sourceLines || [])
    .map((ln) => String(ln || ""))
    .filter((ln) => !DROP_KEYWORDS.some((kw) => ln.includes(kw)))
    .map(toHalfwidthUpper)
    .filter(Boolean);

  const text = lines.join("\n");
  const compact = lines.map((ln) => ln.replace(/\s+/g, "")).join("\n");

  let train = "";
  const mAlpha = text.match(TRAIN_ALPHA_RE);
  const mNum = !mAlpha ? compact.match(TRAIN_NUM_RE) : null;
  const rawCode = mAlpha ? mAlpha[1] : mNum ? mNum[1] : "";
  if (rawCode) train = normalizeTrainCode(rawCode);

  let travelDay = RailTime.todayStart();
  let dateFound = false;
  for (const m of text.matchAll(DATE_RE)) {
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    const d = parseInt(m[3], 10);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= RailTime.lastDayOfMonth(y, mo)) {
      travelDay = RailTime.parseYmd(`${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
      dateFound = true;
      break;
    }
  }

  const clocks = Array.from(text.matchAll(CLOCK_RE));
  const chosenClock =
    clocks.find((m) => m[4] === "开" || m[4] === "开车" || m[4] === "出发") ||
    clocks.find((m) => !m[4]) ||
    null;
  const departure = chosenClock ? parseInt(chosenClock[1], 10) * 60 + parseInt(chosenClock[2], 10) : null;

  const fareM = text.match(FARE_SYM_RE) || text.match(FARE_YUAN_RE);
  const fare = fareM ? fareM[1] : "";

  const seatClassM = compact.match(SEAT_CLASS_RE);
  const carM = text.match(CAR_RE);
  const seatM = compact.match(SEAT_AFTER_CAR_RE) || compact.match(SEAT_STANDALONE_RE);
  const seat = [
    seatClassM ? seatClassM[1] : null,
    carM ? `${carM[1]}车` : null,
    seatM ? seatM[1] : null,
  ].filter(Boolean).join("  ");

  const stNames = extractStations(lines, compact, routing);
  const originName = stNames[0] || "";
  const destName = stNames[1] || "";

  let via = [];
  let rideKm = "";
  let arrival = null;
  let arrivalDay = null;
  let serviceOriginDay = null;
  let reference = null;

  const oKey = stationKey(originName);
  const dKey = stationKey(destName);

  if (dateFound && train && oKey && dKey && timetable) {
    const targetDay = RailTime.dayKey(travelDay);
    let records = [];
    try {
      records = await timetable.lookup(train);
    } catch {
      records = [];
    }
    const matches = [];
    for (const row of records) {
      if (!row.hasStops) continue;
      const stops = row.stops;
      const names = stops.map((s) => stationKey(s.name));
      const ai = names.indexOf(oKey);
      const bi = names.indexOf(dKey);
      if (ai < 0 || bi < 0 || ai >= bi) continue;
      if (row.dated) {
        const offset = Math.floor(stops[ai].departure / 1440);
        const origDay = RailTime.dayKey(RailTime.addDays(-offset, travelDay));
        if (!row.calendar.includes(origDay)) continue;
      } else if (row.version !== targetDay) {
        continue;
      }
      if (departure != null && stops[ai].departure % 1440 !== departure) continue;
      matches.push([row, ai, bi]);
    }
    if (matches.length) {
      reference = `本机找到 ${matches.length} 份匹配站表，可点「查询」核对经停。`;
      if (matches.length === 1 && matches[0][0].dated) {
        const [row, ai, bi] = matches[0];
        const stops = row.stops;
        via = stops.slice(ai + 1, bi).map((s) => ({ name: s.name, pin: null }));
        const s0 = stops[ai];
        const s1 = stops[bi];
        if (s0.km != null && s1.km != null && s1.km > s0.km) rideKm = String(s1.km - s0.km);
        arrival = s1.arrival % 1440;
        const dd = Math.floor(s1.arrival / 1440) - Math.floor(s0.departure / 1440);
        arrivalDay = RailTime.addDays(Math.max(0, dd), travelDay);
        serviceOriginDay = RailTime.dayKey(RailTime.addDays(-Math.floor(s0.departure / 1440), travelDay));
        reference = "已带入当天唯一匹配的图定经停，请与原票核对。";
      }
    } else {
      reference = "暂无完全匹配的本机站表，可核对后手动调整。";
    }
  }

  const ticket = prepareJourney({
    train,
    kind: journeyRoutingKind({ train }),
    origin: { name: originName, pin: null },
    destination: { name: destName, pin: null },
    via,
    travelDay,
    precision: "年月日",
    departure,
    arrival,
    arrivalDay,
    seat,
    fare,
    rideKm,
    serviceOriginDay,
  });

  const gaps = [];
  if (!oKey) gaps.push("出发站");
  if (!dKey) gaps.push("到达站");
  if (!train) gaps.push("车次");
  if (!dateFound) gaps.push("乘车日");
  if (departure == null) gaps.push("发时");

  let duplicateWarning = null;
  if (existingJourneys?.length && dateFound && oKey && dKey) {
    const dup = findDuplicateTicket(existingJourneys, ticket);
    if (dup) {
      duplicateWarning = `疑似与已存车票 ${dup.train || ""}（${RailTime.label(dup.travelDay, dup.precision)}）重复，请核对后再保存。`;
    }
  }

  return {
    ticket,
    dateFound,
    gaps,
    reference,
    duplicateWarning,
  };
}
