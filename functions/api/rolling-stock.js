/**
 * Cloudflare Pages Function: whitelisted rolling stock lookup (RailGo + Open CRH Tracker).
 * Endpoint: GET /api/rolling-stock?code=G1&day=2026-12-28&origin=...&terminal=...&depart=...
 */

const CODE_RE = /^[A-Z0-9]{1,14}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const BAD_CARS = new Set(["", "无", "未知", "不详", "N/A", "NULL", "-", "暂无"]);

async function fetchJsonSafe(url) {
  const resp = await fetch(url, {
    headers: { "User-Agent": "TiedaoJixing-PWA/1.0" },
    signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok && resp.status !== 400 && resp.status !== 404) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return resp.json();
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const code = (url.searchParams.get("code") || "").trim().toUpperCase().split("/")[0];
  const day = (url.searchParams.get("day") || "").trim();
  const origin = (url.searchParams.get("origin") || "").trim();
  const terminal = (url.searchParams.get("terminal") || "").trim();
  const departParam = url.searchParams.get("depart");
  const depart = departParam != null && departParam !== "" ? Number(departParam) : null;

  if (!CODE_RE.test(code) || !DAY_RE.test(day) || !/\d/.test(code)) {
    return Response.json({ error: "请填写有效的车次号和始发日期" }, { status: 400 });
  }

  const stamp = Number(day.replace(/-/g, ""));
  const [y, m, d] = day.split("-").map(Number);
  const dayStartSec = Math.floor((Date.UTC(y, m - 1, d) - 8 * 3600 * 1000) / 1000);
  const future = dayStartSec > Math.floor(Date.now() / 1000);

  let plan = null;
  try {
    const ans = await fetchJsonSafe(`https://rg-api.zenglingkun.cn/api/v2/getTrainMain?trainNum=${encodeURIComponent(code)}&date=${stamp}`);
    const val = ans?.success ? ans.data : null;
    if (val && (val.numberFull || []).includes(code) && (val.rundays || []).includes(String(stamp))) {
      const tt = val.timetable || [];
      if (tt.length >= 2) {
        const st = tt[0];
        const ed = tt[tt.length - 1];
        const dp = String(st.depart || "").split(":");
        const depMin = dp.length === 2 ? Number(dp[0]) * 60 + Number(dp[1]) : null;
        const matchOk =
          (!origin || st.station === origin) &&
          (!terminal || ed.station === terminal) &&
          (depart == null || depMin === depart);
        if (matchOk) {
          const car = String(val.car || "").trim().toUpperCase();
          let model = "";
          let notes = "";
          if (!BAD_CARS.has(car)) {
            const mVol = car.match(/(?:DC|AC)\d+V/);
            model = mVol ? car.slice(0, mVol.index).trim() : car;
            notes = mVol ? car : "";
          }
          plan = {
            stock: {
              model,
              units: "",
              formation: "",
              locomotive: "",
              owner: val.carOwner || "",
              operatorName: [val.bureauShortName, val.runner].filter(Boolean).join(" · "),
              notes,
              source: future ? "RailGo · 计划参考" : "RailGo · 车型参考",
              serviceDay: stamp,
            },
            route: `${st.station} → ${ed.station}`,
          };
        }
      }
    }
  } catch {
    // fall through to Open CRH Tracker
  }

  if (!future && (!plan || !plan.stock.model || plan.stock.model.startsWith("CR"))) {
    try {
      const ans = await fetchJsonSafe(
        `https://crh.lihugang.top/api/v2/history/train/${encodeURIComponent(code)}?start=${dayStartSec}&end=${dayStartSec + 86399}&limit=60`
      );
      const val = ans?.ok ? ans.data : null;
      const targetDay = Math.floor(dayStartSec / 86400);
      if (val?.items?.length) {
        const units = [];
        const models = [];
        const routes = new Set();
        for (const item of val.items) {
          if (item.serviceDay !== targetDay || ![1, 5, 7].includes(item.status)) continue;
          const tt = val.timetableMappings?.[String(item.timetableId)];
          if (!tt) continue;
          const dm = Math.floor(Number(tt.startOffset || 0) / 60);
          if ((origin && tt.startStation !== origin) || (terminal && tt.endStation !== terminal) || (depart != null && dm !== depart)) {
            continue;
          }
          const unit = val.emuCodeMappings?.[String(item.emuId)] || "";
          if (!unit.startsWith("CR") || !unit.includes("-")) continue;
          const model = unit.slice(0, unit.lastIndexOf("-"));
          const route = `${tt.startStation} → ${tt.endStation}`;
          if (plan && plan.route !== route) continue;
          routes.add(route);
          if (!units.includes(unit)) units.push(unit);
          if (!models.includes(model)) models.push(model);
        }
        if (routes.size === 1 && units.length) {
          const base = plan ? { ...plan.stock } : {
            model: "", units: "", formation: "", locomotive: "", owner: "", operatorName: "", notes: "", serviceDay: stamp,
          };
          base.units = units.join(" + ");
          base.model = models.join(" + ");
          base.source = plan ? "Open CRH Tracker · 当日记录 / RailGo" : "Open CRH Tracker · 当日记录";
          if (units.length > 1) base.formation = `记录到 ${units.length} 组车，重联情况待核`;
          return Response.json(
            { stock: base, route: Array.from(routes)[0] },
            { headers: { "Cache-Control": "public, max-age=1800" } }
          );
        }
      }
    } catch {
      // ignore
    }
  }

  if (plan) {
    return Response.json(plan, { headers: { "Cache-Control": "public, max-age=1800" } });
  }
  return Response.json({ stock: null, route: null }, { headers: { "Cache-Control": "public, max-age=300" } });
}
