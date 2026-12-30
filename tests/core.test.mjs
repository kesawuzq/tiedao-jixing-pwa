import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  APPLE_EPOCH_OFFSET,
  RailTime,
  Track,
  decodeAndValidateArchiveV1,
  decodePolylines,
  encodeArchiveV1,
  encodePolylines,
  journeyFromUiDict,
  prepareJourney,
  stationKey,
  normalizeTrainCode,
} from "../public/js/models.js";
import { TicketStore } from "../public/js/storage.js";
import { RoutingEngine } from "../public/js/routing_engine.js";
import { TimetableEngine, bucketForCode } from "../public/js/timetable_engine.js";
import { parseTicketLines } from "../public/js/ticket_parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "..", "public", "data");
const TT_DIR = path.join(DATA_DIR, "timetable");

const meta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "meta.json"), "utf8"));
const routingData = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "routing.json"), "utf8"));
const geomNodeBuf = fs.readFileSync(path.join(DATA_DIR, "routing-geom.bin"));
const geomAb = geomNodeBuf.buffer.slice(geomNodeBuf.byteOffset, geomNodeBuf.byteOffset + geomNodeBuf.byteLength);

const routing = new RoutingEngine(meta, routingData, geomAb);
const store = TicketStore.createMemory();
const timetable = new TimetableEngine({
  baseUrl: "./data/timetable",
  fetchJson: async (relPath) => JSON.parse(fs.readFileSync(path.join(TT_DIR, relPath), "utf8")),
  storage: store,
});

test("meta & routing graph stats match Windows 1.1.0", () => {
  assert.equal(meta.stats.passengerStations, 3351);
  assert.equal(meta.stats.plannedStations, 24);
  assert.equal(meta.stats.routableLines, 935);
  assert.equal(meta.stats.futureLines, 253);
  assert.ok(meta.stats.passages >= 920, `passages=${meta.stats.passages}`);
  assert.ok(meta.stats.junctions >= 2197, `junctions=${meta.stats.junctions}`);
  assert.equal(meta.gdLineIDs.length, 7);
  assert.equal(meta.gdFutureIDs.length, 6);

  // 广九线 / 广深线 alias search
  const gj = routing.searchLines("广九线");
  assert.ok(gj.some((l) => l.name === "广深线"));
  const gs = routing.searchLines("广深线");
  assert.ok(gs.some((l) => l.name === "广深线"));
  const gsh = routing.searchLines("广深港高速铁路");
  const gshDetail = routing.getLineDetail(gsh[0].id);
  assert.equal(gshDetail.stopIds.length, 7);
  assert.ok(gshDetail.sections[0].stations.some((s) => s.name === "香港西九龙"));

  // Station alias search
  const xt = routing.searchStations("新塘");
  assert.ok(xt.some((s) => s.name === "广州新塘"));
});

test("models: whitespace cleanup, negative polyline round-trip & train normalization", () => {
  assert.equal(stationKey("佛山  西"), "佛山西");
  assert.equal(stationKey("广州　白云站"), "广州白云");
  assert.equal(normalizeTrainCode("k842/3次"), "K842/K843");
  assert.equal(normalizeTrainCode("Ｇ７９"), "G79");

  const samplePolys = [
    [[-123.45, 67.89], [0, -10.25], [1250.33, -456.78]],
    [[10.1, 20.2], [30.3, 40.4]],
  ];
  const encoded = encodePolylines(samplePolys);
  const decoded = decodePolylines(encoded);
  assert.deepEqual(decoded, samplePolys);
});

test("classic iOS/Windows routes parity (K842, K831, K1295, K34, 洞口→长沙南, 桂林北→从江)", async () => {
  // K842/K843 2021-04-28 贵阳→广州 15/15
  const k842All = await timetable.lookup("K842");
  assert.equal(k842All.length, 208, `K842 records=${k842All.length}`);
  const k842Rec = k842All.find((r) => r.version === 20210428 && r.number === "K842/K843");
  assert.ok(k842Rec);
  const gyIdx = k842Rec.stops.findIndex((s) => s.name === "贵阳");
  const gzIdx = k842Rec.stops.findIndex((s) => s.name === "广州");
  const k842Prev = timetable.previewLeg(routing, k842Rec.number, k842Rec.version, k842Rec.stops, gyIdx, gzIdx, false);
  assert.equal(k842Prev.matchedLegs, 15);
  assert.equal(k842Prev.totalLegs, 15);

  // K831/K834 2014-11-10 凯里→上海南 12/12
  const k831Rec = (await timetable.lookup("K831/K834")).find((r) => r.version === 20141110);
  assert.ok(k831Rec);
  const klIdx = k831Rec.stops.findIndex((s) => s.name === "凯里");
  const shnIdx = k831Rec.stops.findIndex((s) => s.name === "上海南");
  const k831Prev = timetable.previewLeg(routing, k831Rec.number, k831Rec.version, k831Rec.stops, klIdx, shnIdx, false);
  assert.equal(k831Prev.matchedLegs, 12);
  assert.equal(k831Prev.totalLegs, 12);

  // 洞口→隆回→邵阳→邵东→娄底南→长沙南 5/5
  const hnTrip = journeyFromUiDict({
    train: "G6402",
    kind: Track.HIGH_SPEED,
    origin: { name: "洞口" },
    destination: { name: "长沙南" },
    via: [{ name: "隆回" }, { name: "邵阳" }, { name: "邵东" }, { name: "娄底南" }],
    travelDayStr: "2024-05-01",
    precision: "年月日",
  });
  const hnPrev = routing.previewJourney(hnTrip);
  assert.equal(hnPrev.matchedLegs, 5);
  assert.equal(hnPrev.totalLegs, 5);

  // 桂林北→从江 via 桂西桂北联络线
  const glTrip = journeyFromUiDict({
    train: "D2802",
    kind: Track.HIGH_SPEED,
    origin: { name: "桂林北" },
    destination: { name: "从江" },
    travelDayStr: "2024-05-01",
    precision: "年月日",
  });
  const glPrev = routing.previewJourney(glTrip);
  assert.equal(glPrev.matchedLegs, 1);
  assert.equal(glPrev.totalLegs, 1);

  // K1295/K1298 2026-11-14 西安→广州白云 13/13 (and zero internal spaces in stops)
  const k1298Rec = (await timetable.lookup("K1295/K1298")).find((r) => r.version === 20261114);
  assert.ok(k1298Rec);
  assert.ok(k1298Rec.stops.every((s) => !/[\s\u3000]/.test(s.name)));
  const xaIdx = k1298Rec.stops.findIndex((s) => s.name === "西安");
  const byIdx = k1298Rec.stops.findIndex((s) => s.name === "广州白云");
  const k1298Prev = timetable.previewLeg(routing, k1298Rec.number, k1298Rec.version, k1298Rec.stops, xaIdx, byIdx, false);
  assert.equal(k1298Prev.matchedLegs, 13);
  assert.equal(k1298Prev.totalLegs, 13);

  // K34/K35 2024-11-06 深圳→南京 10/10 + 铜陵→芜湖 linked run + 芜湖→马鞍山 宁芜线
  const k34Rec = (await timetable.lookup("K34/K35")).find((r) => r.version === 20241106);
  assert.ok(k34Rec);
  const szIdx = k34Rec.stops.findIndex((s) => s.name === "深圳");
  const njIdx = k34Rec.stops.findIndex((s) => s.name === "南京");
  const k34Prev = timetable.previewLeg(routing, k34Rec.number, k34Rec.version, k34Rec.stops, szIdx, njIdx, false);
  assert.equal(k34Prev.matchedLegs, 10);
  assert.equal(k34Prev.totalLegs, 10);

  const tlSt = routing.searchStations("铜陵")[0];
  const whSt = routing.searchStations("芜湖")[0];
  const segs = routing.getSegments(tlSt.id, tlSt.id, whSt.id);
  assert.ok(segs.linkedRuns.some((x) => x.endName === "芜湖"));

  const whMa = journeyFromUiDict({
    train: "K34/K35",
    origin: { name: "芜湖" },
    destination: { name: "马鞍山" },
    travelDayStr: "2024-11-06",
    precision: "年月日",
  });
  const whMaPrev = routing.previewJourney(whMa);
  assert.equal(whMaPrev.matchedLegs, 1);
  assert.ok(whMaPrev.legs[0].selected.title.includes("宁芜线"));

  // Z170/Z167 2025 vs 2026 comparison
  const zCmp = await timetable.z170Compare(routing);
  assert.equal(zCmp.versions.length, 2);
  assert.equal(zCmp.versions[0].matchedLegs, 14);
  assert.equal(zCmp.versions[0].legCount, 14);
  assert.equal(zCmp.versions[1].matchedLegs, 21);
  assert.equal(zCmp.versions[1].legCount, 21);
});

test("1.1.0 K926 nationwide connectors & ordinary HSR guard", () => {
  const k926 = journeyFromUiDict({
    train: "K926",
    kind: Track.CONVENTIONAL,
    origin: { name: "深圳东" },
    destination: { name: "怀化" },
    via: [{ name: "广州北" }, { name: "衡阳" }, { name: "洞口" }, { name: "安江东" }],
    travelDayStr: "2023-05-04",
    precision: "年月日",
  });
  const prev = routing.previewJourney(k926);
  assert.equal(prev.matchedLegs, 2);
  assert.equal(prev.totalLegs, 5);
  assert.equal(prev.recommendedCount, 3);

  const choices = {};
  for (const lg of prev.legs) {
    if (lg.mode === "recommended" && lg.recommended) {
      choices[lg.key] = lg.recommended.id;
      assert.ok(!lg.recommended.title.includes("京广高速线"), `unexpected HSR in ${lg.recommended.title}`);
      assert.ok(!lg.recommended.title.includes("沪昆高速线"), `unexpected HSR in ${lg.recommended.title}`);
    }
  }
  const applied = routing.previewJourney({ ...k926, routeChoices: choices });
  assert.equal(applied.matchedLegs, 5);
  assert.equal(applied.totalLegs, 5);
  assert.equal(applied.recommendedCount, 0);

  // K-train must never pick 京广高速线 on 广州北 → 衡阳
  const hy = journeyFromUiDict({
    train: "K926",
    kind: Track.CONVENTIONAL,
    origin: { name: "广州北" },
    destination: { name: "衡阳" },
    travelDayStr: "2023-05-04",
    precision: "年月日",
  });
  const hyPrev = routing.previewJourney(hy);
  assert.equal(hyPrev.matchedLegs, 1);
  assert.ok(!hyPrev.legs[0].selected.title.includes("京广高速线"));
});

test("anti-disconnect: aliases, intermediate bridging & unmapped endpoints", () => {
  // Alias fallback preserves original ticket face name
  const aliasTrip = journeyFromUiDict({
    train: "C7001",
    origin: { name: "新塘" },
    destination: { name: "松江南" },
    travelDayStr: "2025-06-01",
    precision: "年月日",
  });
  const aliasPrev = routing.previewJourney(aliasTrip);
  assert.equal(aliasPrev.legs[0].startResolved, true);
  assert.equal(aliasPrev.legs[0].endResolved, true);
  assert.equal(aliasPrev.legs[0].startName, "新塘");
  assert.equal(aliasPrev.legs[0].endName, "松江南");
  assert.equal(aliasPrev.legs[0].aliasedStart, "广州新塘");
  assert.equal(aliasPrev.legs[0].aliasedEnd, "上海松江");

  // Unmapped intermediate stop bridging
  const bridgeTrip = journeyFromUiDict({
    train: "G79",
    kind: Track.HIGH_SPEED,
    origin: { name: "广州南" },
    destination: { name: "深圳北" },
    via: [{ name: "庆盛" }, { name: "虎门" }],
    travelDayStr: "2025-06-01",
    precision: "年月日",
  });
  const bridgePrev = routing.previewJourney(bridgeTrip);
  assert.equal(bridgePrev.totalLegs, 2);
  assert.equal(bridgePrev.matchedLegs, 2);
  assert.deepEqual(bridgePrev.legs[0].bridgedOver, ["庆盛"]);
  assert.equal(bridgePrev.legs[0].startName, "广州南");
  assert.equal(bridgePrev.legs[0].endName, "虎门");

  // Unmapped origin still honestly reported as missing
  const badTrip = journeyFromUiDict({
    train: "G1",
    origin: { name: "不存在小站" },
    destination: { name: "广州南" },
    travelDayStr: "2025-06-01",
    precision: "年月日",
  });
  const badPrev = routing.previewJourney(badTrip);
  assert.equal(badPrev.matchedLegs, 0);
  assert.equal(badPrev.legs[0].mode, "missing");
  assert.equal(badPrev.legs[0].startResolved, false);
});

test("sharded timetable lookup: K6, G79, date window & 40 revisions", async () => {
  assert.equal(bucketForCode("K6"), "K6");
  assert.equal(bucketForCode("G79"), "G7");
  assert.equal(bucketForCode("Z170"), "Z1");
  assert.equal(bucketForCode("6025"), "N6");

  const k6 = await timetable.lookup("K6");
  assert.ok(k6.length > 0, "Expected K6 history records");
  const g79 = await timetable.lookup("G79");
  assert.ok(g79.length > 0, "Expected G79 records");

  const win = await timetable.searchWindow("K842", { dateStr: "2021-04-28", precision: "年月日" });
  assert.ok(win.matched.some((r) => r.version === 20210428));
  const winFar = await timetable.searchWindow("K842", { dateStr: "2026-01-01", precision: "年月日" });
  assert.equal(winFar.matched.length, 0);
  assert.ok(winFar.nearby.length > 0);

  const revs = await timetable.getRevisions();
  assert.equal(revs.length, 40);
});

test("Swift Archive v1 round-trip, TicketStore merge/recovery, heatmap & totals", async () => {
  const t1 = routing.capture(journeyFromUiDict({
    train: "G79",
    kind: Track.HIGH_SPEED,
    origin: { name: "广州南" },
    destination: { name: "深圳北" },
    travelDayStr: "2025-05-01",
    precision: "年月日",
    departure: 600,
    arrival: 635,
    seat: "二等座 05车06F",
    fare: "74.5",
  }));
  const t2 = routing.capture(journeyFromUiDict({
    train: "G80",
    kind: Track.HIGH_SPEED,
    origin: { name: "深圳北" },
    destination: { name: "广州南" },
    travelDayStr: "2025-05-02",
    precision: "年月日",
    departure: 900,
    arrival: 935,
  }));
  const tFuture = routing.capture(journeyFromUiDict({
    train: "G1",
    kind: Track.HIGH_SPEED,
    origin: { name: "广州南" },
    destination: { name: "深圳北" },
    travelDayStr: "2099-01-01",
    precision: "年月日",
  }));

  await store.upsert(t1);
  await store.upsert(t2);
  await store.upsert(tFuture);

  const json = await store.exportArchiveJson();
  const raw = JSON.parse(json);
  assert.equal(raw.version, 1);
  assert.equal(raw.journeys.length, 3);
  assert.ok(Array.isArray(raw.shapes) && raw.shapes.length > 0);
  // Apple 2001 epoch check: 2025-05-01 is roughly 7.67e8 seconds after 2001-01-01
  assert.ok(raw.journeys[0].travelDay > 7e8);
  assert.ok(Math.abs(raw.journeys[0].travelDay + APPLE_EPOCH_OFFSET - Date.UTC(2099, 0, 1) / 1000 + 8 * 3600) < 2);

  const decoded = decodeAndValidateArchiveV1(json);
  assert.equal(decoded.journeys.length, 3);
  assert.ok(decoded.journeys.every((j) => j.savedTrack && j.savedTrack.pieces.length > 0));

  // Merge import into a fresh store
  const store2 = TicketStore.createMemory();
  const prev = await store2.previewImport(json);
  assert.equal(prev.added, 3);
  assert.equal(prev.updated, 0);
  const imp = await store2.applyImport(json);
  assert.equal(imp.added, 3);
  assert.equal(imp.count, 3);

  // Soft delete & 30-day recovery
  assert.equal(await store2.delete(t1.id), true);
  assert.equal((await store2.list()).length, 2);
  assert.equal((await store2.listRecovery()).length, 1);
  assert.ok(await store2.restore(t1.id));
  assert.equal((await store2.list()).length, 3);

  // Heatmap ignores future tickets and counts forward/reverse
  const items = await store2.list();
  const heat = routing.buildHeatmap(items);
  assert.ok(heat.sections.length > 0);
  assert.equal(heat.sections[0].count, 2);
  assert.equal(heat.sections[0].forward, 1);
  assert.equal(heat.sections[0].reverse, 1);

  const totals = routing.buildTotals(items);
  assert.equal(totals.count, 2);
  assert.ok(totals.totalKm > 50);
  assert.equal(totals.stations, 2);

  // Date label UTC+8 check
  assert.equal(RailTime.dateLabel(20230504), "2023.05.04");
  const prepared = prepareJourney({ ...t1, precision: "年月", travelDay: RailTime.parseYmd("2025-05-19") });
  assert.equal(RailTime.toYmd(prepared.travelDay), "2025-05-01");
});

test("ticket_parser: electronic ticket, spaced old ticket, numeric train, privacy drop & duplicate warning", async () => {
  const existing = [
    journeyFromUiDict({
      train: "G79",
      kind: Track.HIGH_SPEED,
      origin: { name: "广州南" },
      destination: { name: "深圳北" },
      travelDayStr: "2025-05-01",
      precision: "年月日",
      departure: 600,
    }),
  ];

  const g79Res = await parseTicketLines(
    [
      "广州南站 G79 深圳北站",
      "2025年05月01日 10:00开 05车06F",
      "二等座 ￥74.5元",
      "身份证 440101199001011234",
      "订单号 E123456789",
    ],
    routing,
    timetable,
    existing
  );
  assert.equal(g79Res.ticket.train, "G79");
  assert.equal(g79Res.ticket.origin.name, "广州南");
  assert.equal(g79Res.ticket.destination.name, "深圳北");
  assert.equal(g79Res.dateFound, true);
  assert.equal(RailTime.toYmd(g79Res.ticket.travelDay), "2025-05-01");
  assert.equal(g79Res.ticket.departure, 600);
  assert.equal(g79Res.ticket.fare, "74.5");
  assert.ok(g79Res.ticket.seat.includes("二等座"));
  assert.ok(g79Res.duplicateWarning && g79Res.duplicateWarning.includes("重复"));
  assert.ok(!JSON.stringify(g79Res).includes("440101199001011234"));
  assert.ok(!JSON.stringify(g79Res).includes("E123456789"));

  // Old paper ticket with inter-character spaces and pure 4-digit train
  const oldRes = await parseTicketLines(
    [
      "广 州 站 6025 韶 关 东 站",
      "2014年10月02日 08:30开",
      "硬座 12.5元",
    ],
    routing,
    null,
    []
  );
  assert.equal(oldRes.ticket.train, "6025");
  assert.equal(oldRes.ticket.origin.name, "广州");
  assert.equal(oldRes.ticket.destination.name, "韶关东");
  assert.equal(oldRes.ticket.fare, "12.5");
});
