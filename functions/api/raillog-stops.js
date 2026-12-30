/**
 * Cloudflare Pages Function: whitelisted proxy for RailLog historical stops.
 * Endpoint: GET /api/raillog-stops?trainNumber=G1&version=2018.01.03
 */

const TRAIN_RE = /^[A-Z0-9/]{1,24}$/;
const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}$/;

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const trainNumber = (url.searchParams.get("trainNumber") || "").trim().toUpperCase();
  const version = (url.searchParams.get("version") || "").trim();

  if (!TRAIN_RE.test(trainNumber) || !VERSION_RE.test(version)) {
    return Response.json({ error: "车次或版本参数无效" }, { status: 400 });
  }

  const upstream = `https://api.raillog.top/api/train-timetables?${new URLSearchParams({
    trainNumber,
    version,
  }).toString()}`;

  try {
    const resp = await fetch(upstream, {
      headers: { "User-Agent": "TiedaoJixing-PWA/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      return Response.json({ error: "暂时无法读取这版停站" }, { status: resp.status });
    }
    const text = await resp.text();
    return new Response(text, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return Response.json({ error: "连接 RailLog 超时，请稍后重试或手填" }, { status: 502 });
  }
}
