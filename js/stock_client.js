/**
 * Optional rolling-stock query client via Cloudflare Pages Function (`/api/rolling-stock`).
 * Gracefully degrades to manual entry when offline or hosted on a pure static server.
 */

import { RailTime, normalizeTrainCode } from "./models.js";

const memCache = new Map();
const lastAttempt = new Map();

export async function queryRollingStock({ code, travelDay, origin = "", terminal = "", departure = null }) {
  const prefix = normalizeTrainCode(code).split("/", 1)[0];
  if (!prefix) throw new Error("请先填写车次号");
  const dayStr = RailTime.toYmd(travelDay);
  const key = `${prefix}|${dayStr}|${origin}|${terminal}|${departure ?? -1}`;
  const now = Date.now();
  const cached = memCache.get(key);
  if (cached && now - cached.ts < 30 * 60 * 1000) return cached.data;
  const last = lastAttempt.get(key) || 0;
  if (now - last < 15_000) throw new Error("查询太频繁，请稍后再试");
  lastAttempt.set(key, now);

  const params = new URLSearchParams({ code: prefix, day: dayStr });
  if (origin) params.set("origin", origin);
  if (terminal) params.set("terminal", terminal);
  if (departure != null) params.set("depart", String(departure));

  let res;
  try {
    res = await fetch(`/api/rolling-stock?${params.toString()}`);
  } catch {
    throw new Error("当前离线或未配置代理服务，可手动填写车型。");
  }
  if (!res.ok) {
    let msg = "当前环境暂不支持联网查车型，可手动填写。";
    try {
      const errObj = await res.json();
      if (errObj?.error) msg = errObj.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const data = await res.json();
  memCache.set(key, { ts: now, data });
  return data;
}
