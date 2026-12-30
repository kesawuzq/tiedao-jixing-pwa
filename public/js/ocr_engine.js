/**
 * On-demand offline PP-OCRv4 engine running in browser via onnxruntime-web WASM.
 *
 * - Models (~15.4 MB) & WASM runtime (~14.2 MB) are ONLY fetched when user opens
 *   "拍照识票" and triggers recognition, then cached in `tj-ocr-v1` Cache Storage.
 * - Single-threaded WASM (`numThreads = 1`) requires zero COOP/COEP headers,
 *   working seamlessly on iOS Safari & plain Cloudflare Pages hosting.
 * - Privacy: NEVER persists uploaded images or raw OCR text dumps.
 */

import { parseTicketLines } from "./ticket_parser.js";

const OCR_CACHE_NAME = "tj-ocr-v1";
const OCR_BASE = "./data/ocr";
const MODEL_FILES = {
  det: `${OCR_BASE}/ch_PP-OCRv4_det_infer.onnx`,
  cls: `${OCR_BASE}/ch_ppocr_mobile_v2.0_cls_infer.onnx`,
  rec: `${OCR_BASE}/ch_PP-OCRv4_rec_infer.onnx`,
  keys: `${OCR_BASE}/ppocr_keys_v1.txt`,
};

let ortMod = null;
let detSession = null;
let clsSession = null;
let recSession = null;
let recDict = null;
let loadPromise = null;

async function fetchCachedBytes(url) {
  if (typeof caches !== "undefined") {
    const cache = await caches.open(OCR_CACHE_NAME);
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
    const res = await fetch(url);
    if (!res.ok) throw new Error(`下载模型失败：${url} (${res.status})`);
    await cache.put(url, res.clone());
    return new Uint8Array(await res.arrayBuffer());
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载模型失败：${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function getOcrCacheStatus() {
  if (typeof caches === "undefined") return { supported: false, cached: 0, total: 3 };
  const cache = await caches.open(OCR_CACHE_NAME);
  let cached = 0;
  for (const key of ["det", "cls", "rec"]) {
    const hit = await cache.match(MODEL_FILES[key]);
    if (hit) cached += 1;
  }
  return { supported: true, cached, total: 3 };
}

export async function ensureOcrLoaded(onProgress = null) {
  if (detSession && recSession && recDict) return;
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      if (onProgress) onProgress("正在加载 OCR 推理引擎…", 10);
      ortMod = await import("./../data/ocr/ort/ort.wasm.min.mjs");
      ortMod.env.wasm.numThreads = 1;
      ortMod.env.wasm.simd = true;
      ortMod.env.wasm.wasmPaths = new URL("./data/ocr/ort/", window.location.href).href;

      if (onProgress) onProgress("正在读取中文字符字典…", 22);
      const keysBytes = await fetchCachedBytes(MODEL_FILES.keys);
      const keysText = new TextDecoder("utf-8").decode(keysBytes);
      // CTC index 0 = blank, 1..N = characters, N+1 = space
      recDict = ["", ...keysText.split(/\r?\n/).filter((l) => l.length > 0), " "];

      const opts = { executionProviders: ["wasm"] };
      if (onProgress) onProgress("正在加载文本检测模型（4.5 MB）…", 42);
      const detBytes = await fetchCachedBytes(MODEL_FILES.det);
      detSession = await ortMod.InferenceSession.create(detBytes, opts);

      if (onProgress) onProgress("正在加载方向分类模型（0.6 MB）…", 60);
      const clsBytes = await fetchCachedBytes(MODEL_FILES.cls);
      clsSession = await ortMod.InferenceSession.create(clsBytes, opts);

      if (onProgress) onProgress("正在加载中文识别模型（10.4 MB）…", 82);
      const recBytes = await fetchCachedBytes(MODEL_FILES.rec);
      recSession = await ortMod.InferenceSession.create(recBytes, opts);

      if (onProgress) onProgress("离线识别引擎已就绪", 100);
    } catch (err) {
      loadPromise = null;
      throw err;
    }
  })();
  return loadPromise;
}

function loadImageToCanvas(file, maxSide = 960) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      const scale = Math.min(1, maxSide / Math.max(w, h));
      w = Math.max(32, Math.round(w * scale));
      h = Math.max(32, Math.round(h * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve({ canvas: c, origW: w, origH: h });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("无法读取这张图片。"));
    };
    img.src = url;
  });
}

function makeDetTensor(srcCanvas) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  // Pad to multiple of 32 (white padding preserves clean borders for DBNet)
  const padW = Math.ceil(w / 32) * 32;
  const padH = Math.ceil(h / 32) * 32;
  const c = document.createElement("canvas");
  c.width = padW;
  c.height = padH;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, padW, padH);
  ctx.drawImage(srcCanvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, padW, padH);
  const hw = padW * padH;
  const f32 = new Float32Array(3 * hw);
  // PaddleOCR DBNet uses BGR order with ImageNet mean/std
  for (let i = 0; i < hw; i += 1) {
    const r = data[i * 4] / 255;
    const g = data[i * 4 + 1] / 255;
    const b = data[i * 4 + 2] / 255;
    f32[i] = (b - 0.485) / 0.229;
    f32[hw + i] = (g - 0.456) / 0.224;
    f32[2 * hw + i] = (r - 0.406) / 0.225;
  }
  return { tensor: new ortMod.Tensor("float32", f32, [1, 3, padH, padW]), width: padW, height: padH };
}

/**
 * Extract axis-aligned text boxes from DBNet probability map via BFS connected components.
 */
function extractBoxes(probMap, mapW, mapH, imgW, imgH) {
  const thresh = 0.28;
  const boxThresh = 0.42;
  const visited = new Uint8Array(mapW * mapH);
  const boxes = [];
  const stack = new Int32Array(mapW * mapH);

  for (let y = 0; y < Math.min(mapH, imgH); y += 1) {
    for (let x = 0; x < Math.min(mapW, imgW); x += 1) {
      const idx = y * mapW + x;
      if (visited[idx] || probMap[idx] <= thresh) continue;
      let sp = 0;
      stack[sp++] = idx;
      visited[idx] = 1;
      let minX = x, maxX = x, minY = y, maxY = y;
      let sum = 0;
      let cnt = 0;
      while (sp > 0) {
        const cur = stack[--sp];
        const cy = (cur / mapW) | 0;
        const cx = cur - cy * mapW;
        sum += probMap[cur];
        cnt += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && !visited[cur - 1] && probMap[cur - 1] > thresh) { visited[cur - 1] = 1; stack[sp++] = cur - 1; }
        if (cx + 1 < imgW && !visited[cur + 1] && probMap[cur + 1] > thresh) { visited[cur + 1] = 1; stack[sp++] = cur + 1; }
        if (cy > 0 && !visited[cur - mapW] && probMap[cur - mapW] > thresh) { visited[cur - mapW] = 1; stack[sp++] = cur - mapW; }
        if (cy + 1 < imgH && !visited[cur + mapW] && probMap[cur + mapW] > thresh) { visited[cur + mapW] = 1; stack[sp++] = cur + mapW; }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (cnt < 12 || bw < 6 || bh < 5) continue;
      if (sum / cnt < boxThresh) continue;

      // DBNet unclip expansion so Chinese glyphs never get clipped at top/bottom/sides
      const pad = Math.max(4, Math.min(20, Math.round(Math.min(bw, bh) * 0.42)));
      const x0 = Math.max(0, minX - pad);
      const y0 = Math.max(0, minY - Math.round(pad * 0.85));
      const x1 = Math.min(imgW, maxX + 1 + pad);
      const y1 = Math.min(imgH, maxY + 1 + Math.round(pad * 0.85));
      boxes.push({ x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, midY: (y0 + y1) / 2 });
    }
  }
  return boxes;
}

function makeCropTensor(srcCanvas, box, targetH = 48, rotate180 = false, fixedW = null) {
  const ratio = targetH / Math.max(1, box.h);
  const w = fixedW || Math.max(16, Math.min(1280, Math.round(box.w * ratio)));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = targetH;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, w, targetH);
  if (rotate180) {
    ctx.translate(w, targetH);
    ctx.rotate(Math.PI);
  }
  ctx.drawImage(srcCanvas, box.x0, box.y0, box.w, box.h, 0, 0, w, targetH);
  const { data } = ctx.getImageData(0, 0, w, targetH);
  const hw = w * targetH;
  const f32 = new Float32Array(3 * hw);
  // PP-OCRv4 rec/cls uses BGR normalized to [-1, 1]
  for (let i = 0; i < hw; i += 1) {
    f32[i] = (data[i * 4 + 2] / 255 - 0.5) / 0.5;
    f32[hw + i] = (data[i * 4 + 1] / 255 - 0.5) / 0.5;
    f32[2 * hw + i] = (data[i * 4] / 255 - 0.5) / 0.5;
  }
  return new ortMod.Tensor("float32", f32, [1, 3, targetH, w]);
}

function ctcDecode(logits, timeSteps, vocabSize) {
  let text = "";
  let prevIdx = 0;
  let scoreSum = 0;
  let charCnt = 0;
  for (let t = 0; t < timeSteps; t += 1) {
    const off = t * vocabSize;
    let bestIdx = 0;
    let bestVal = logits[off];
    for (let v = 1; v < vocabSize; v += 1) {
      if (logits[off + v] > bestVal) {
        bestVal = logits[off + v];
        bestIdx = v;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prevIdx) {
      const ch = recDict[bestIdx] || "";
      if (ch) {
        text += ch;
        scoreSum += bestVal;
        charCnt += 1;
      }
    }
    prevIdx = bestIdx;
  }
  return { text: text.trim(), score: charCnt ? scoreSum / charCnt : 0 };
}

export async function recognizeTicketFile(file, routing, timetable, existingJourneys, onProgress = null) {
  await ensureOcrLoaded(onProgress);
  if (onProgress) onProgress("正在检测车票文字区域…", 40);
  const { canvas, origW, origH } = await loadImageToCanvas(file, 960);
  const detIn = makeDetTensor(canvas);
  const detName = detSession.inputNames[0];
  const detOut = await detSession.run({ [detName]: detIn.tensor });
  const probTensor = detOut[detSession.outputNames[0]];
  const boxes = extractBoxes(probTensor.data, detIn.width, detIn.height, origW, origH);

  if (!boxes.length) {
    throw new Error("未读到清晰文字，请拍亮一点或裁剪出票面。");
  }

  const recognized = [];
  const recName = recSession.inputNames[0];
  const clsName = clsSession.inputNames[0];

  for (let i = 0; i < boxes.length; i += 1) {
    const box = boxes[i];
    if (onProgress) {
      const pct = 45 + Math.round(((i + 1) / boxes.length) * 50);
      onProgress(`正在识别文字 ${i + 1} / ${boxes.length}…`, pct);
    }
    let rot = false;
    // Run orientation check for elongated horizontal text boxes
    if (box.w > box.h * 1.4) {
      const ct = makeCropTensor(canvas, box, 48, false, 192);
      const cout = await clsSession.run({ [clsName]: ct });
      const probs = cout[clsSession.outputNames[0]].data;
      if (probs[1] > 0.9 && probs[1] > probs[0]) rot = true;
    }
    const rt = makeCropTensor(canvas, box, 48, rot, null);
    const rout = await recSession.run({ [recName]: rt });
    const outT = rout[recSession.outputNames[0]];
    const [, timeSteps, vocabSize] = outT.dims;
    const decoded = ctcDecode(outT.data, timeSteps, vocabSize);
    if (decoded.text && decoded.score >= 0.25) {
      recognized.push({ ...box, text: decoded.text, score: decoded.score });
    }
  }

  // Group into reading-order rows (matching ocr_service.py 0.52 * max(h1, h2))
  recognized.sort((a, b) => (a.midY !== b.midY ? a.midY - b.midY : a.x0 - b.x0));
  const rows = [];
  for (const w of recognized) {
    if (rows.length) {
      const first = rows[rows.length - 1][0];
      if (Math.abs(first.midY - w.midY) < Math.max(first.h, w.h) * 0.52) {
        rows[rows.length - 1].push(w);
        continue;
      }
    }
    rows.push([w]);
  }
  const lines = rows.map((r) => r.sort((a, b) => a.x0 - b.x0).map((x) => x.text).join(" "));
  if (!lines.length) throw new Error("未读到清晰文字。");

  return parseTicketLines(lines, routing, timetable, existingJourneys);
}
