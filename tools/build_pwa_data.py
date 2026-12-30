#!/usr/bin/env python3
"""Static data, icon & asset compiler for 《铁道纪行》 standalone offline PWA.

Strictly READ-ONLY against:
  - ../阿文的铁道大纪行_1.0-9_开发交接_20261228/RailJournal/
  - ../阿文的铁道大纪行_1.0-9_开发交接_20261228/WindowsApp/
  - installed rapidocr_onnxruntime/models/

Emits all compiled static artifacts into ./public/.
Never reads, copies, or touches personal ticket files (journeys-v1.json).
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import struct
import sys
import time
from typing import Any

from PIL import Image, ImageOps
import onnxruntime as ort
import rapidocr_onnxruntime

PWA_ROOT = Path(__file__).resolve().parent.parent
WORKSPACE_ROOT = PWA_ROOT.parent
HANDOFF_DIR = WORKSPACE_ROOT / "阿文的铁道大纪行_1.0-9_开发交接_20261228"
RAIL_DIR = HANDOFF_DIR / "RailJournal"
ASSETS_DIR = RAIL_DIR / "Assets.xcassets"
PUBLIC_DIR = PWA_ROOT / "public"

# Allow read-only import of WindowsApp backend engine (no side effects).
sys.path.insert(0, str(HANDOFF_DIR))
from WindowsApp.backend.atlas_engine import (  # noqa: E402
    AtlasEngine,
    GUANGDONG_EXTRAS,
    GUANGDONG_NAMES,
    MIXED_TRAFFIC_LINES,
    SHENZHEN_NAMES,
    STATION_ALIASES,
)

_WS_RE = re.compile(r"[\s\u3000]+")


def clean_station_name(name: Any) -> str:
    return _WS_RE.sub("", str(name or "").strip())


def bucket_for_code(code: str) -> str:
    """Deterministic shard bucket key shared identically with timetable_engine.js."""
    s = (code or "").strip().upper()
    if not s:
        return "OTHER"
    ch = s[0]
    if ch in "GCDKTSVYZ":
        d = s[1] if len(s) > 1 and s[1].isdigit() else "_"
        return f"{ch}{d}"
    if ch.isdigit():
        return f"N{ch}"
    return "OTHER"


def write_json(path: Path, data: Any) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.write_bytes(raw)
    return len(raw)


def build_inverted_icons() -> None:
    """Invert Rail.png: black -> pure white (#FFFFFF), silver chrome -> obsidian/graphite black."""
    src = ASSETS_DIR / "AppIcon.appiconset" / "Rail.png"
    out_dir = PUBLIC_DIR / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)

    img = Image.open(src).convert("RGB")
    # Invert luminance first, then apply clean levels curve:
    # original near-black (<= 8 -> inverted >= 247) snaps cleanly to pure white #FFFFFF,
    # original bright silver (>= 240 -> inverted <= 15) deepens to rich obsidian #0B1220.
    inv = ImageOps.invert(img)
    lut_r: list[int] = []
    lut_g: list[int] = []
    lut_b: list[int] = []
    for v in range(256):
        if v >= 244:
            # Pure crisp white background
            lut_r.append(255)
            lut_g.append(255)
            lut_b.append(255)
        else:
            # Slight cool obsidian tint on dark chrome lines while preserving metallic bevel
            t = v / 244.0
            # Mild S-curve to deepen blacks without crushing subtle silver gradients
            t_adj = t ** 1.18
            lut_r.append(min(255, max(10, int(round(10 + 245 * t_adj)))))
            lut_g.append(min(255, max(16, int(round(16 + 239 * t_adj)))))
            lut_b.append(min(255, max(28, int(round(28 + 227 * t_adj)))))
    styled = inv.point(lut_r + lut_g + lut_b)

    # For maskable 512 icon, add gentle white margin so iOS/Android masks never clip the train outline
    specs = [
        ("apple-touch-icon.png", 180, 0.90),
        ("icon-192.png", 192, 0.90),
        ("icon-512.png", 512, 0.90),
        ("favicon.png", 64, 0.94),
    ]
    for fname, size, scale in specs:
        canvas = Image.new("RGB", (size, size), (255, 255, 255))
        inner = max(1, int(round(size * scale)))
        resized = styled.resize((inner, inner), Image.Resampling.LANCZOS)
        off = (size - inner) // 2
        canvas.paste(resized, (off, off))
        canvas.save(out_dir / fname, format="PNG", optimize=True)
    print(f"[OK] Icons generated in {out_dir}")


def build_webp_assets() -> None:
    """Convert Relief.png and 5 transparent HD assets into lightweight WebP."""
    out_dir = PUBLIC_DIR / "assets"
    out_dir.mkdir(parents=True, exist_ok=True)
    mapping = [
        (RAIL_DIR / "Relief.png", "relief.webp", "RGB", 84),
        (ASSETS_DIR / "NationalTrain.imageset" / "国铁车头_高清透明.png", "national-train.webp", "RGBA", 88),
        (ASSETS_DIR / "IntercityTrain.imageset" / "私铁车头_高清透明.png", "intercity-train.webp", "RGBA", 88),
        (ASSETS_DIR / "SideTrain.imageset" / "国铁侧面列车_高清透明.png", "side-train.webp", "RGBA", 88),
        (ASSETS_DIR / "ShenzhenTicket.imageset" / "ShenzhenTicket.png", "shenzhen-ticket.webp", "RGBA", 88),
        (ASSETS_DIR / "BlueTicket.imageset" / "BlueTicket.png", "blue-ticket.webp", "RGBA", 88),
    ]
    total_src = 0
    total_dst = 0
    for src, dst_name, mode, quality in mapping:
        total_src += src.stat().st_size
        im = Image.open(src).convert(mode)
        # Keep icons/trains crisp while capping excessive texture sizes for mobile RAM
        if dst_name in ("national-train.webp", "intercity-train.webp", "shenzhen-ticket.webp", "blue-ticket.webp"):
            if max(im.size) > 512:
                im.thumbnail((512, 512), Image.Resampling.LANCZOS)
        elif dst_name == "side-train.webp":
            if im.width > 960:
                ratio = 960 / im.width
                im = im.resize((960, max(1, int(round(im.height * ratio)))), Image.Resampling.LANCZOS)
        out = out_dir / dst_name
        im.save(out, format="WEBP", quality=quality, method=6)
        total_dst += out.stat().st_size
        print(f"  - {dst_name}: {src.stat().st_size/1024:.0f} KB -> {out.stat().st_size/1024:.0f} KB")
    print(f"[OK] WebP assets: {total_src/1024/1024:.2f} MB -> {total_dst/1024/1024:.2f} MB")


def build_map_and_routing() -> AtlasEngine:
    t0 = time.perf_counter()
    atlas = AtlasEngine(RAIL_DIR)
    print(f"[OK] Loaded AtlasEngine in {time.perf_counter() - t0:.2f}s")

    data_dir = PUBLIC_DIR / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    # 1. meta.json (extended with offline lineDetails, stationAliases, oldPins)
    meta = atlas.build_meta()
    line_details: dict[str, Any] = {}
    for f in atlas.map_features:
        if f.kind is None or f.layer >= 3 or f.id in atlas.map_parents:
            continue
        sections = [
            {"name": sec.name, "isAccess": bool(sec.is_access), "ids": list(sec.ids)}
            for sec in f.sections
        ]
        line_details[str(f.id)] = {
            "id": f.id,
            "name": f.name,
            "title": atlas.feature_title(f),
            "layer": f.layer,
            "isUnopened": bool(f.is_unopened),
            "accessOnly": bool(f.access_only),
            "gdName": f.gd_name,
            "subname": f.subname,
            "stopIds": list(f.stop_ids),
            "sections": sections,
            "bounds": list(f.bounds) if f.bounds else None,
        }
    meta["lineDetails"] = line_details
    meta["stationAliases"] = dict(STATION_ALIASES)
    meta["oldPins"] = {k: [pt[0], pt[1]] for k, pt in atlas.old_pins.items()}
    meta["guangdongNames"] = list(GUANGDONG_NAMES)
    meta["shenzhenNames"] = list(SHENZHEN_NAMES)
    meta["guangdongExtras"] = list(GUANGDONG_EXTRAS)
    meta_bytes = write_json(data_dir / "meta.json", meta)
    print(f"  - meta.json: {meta_bytes/1024:.1f} KB")

    # 2. Binary LOD 0/1/2 geometry
    for lod in (0, 1, 2):
        raw = atlas.export_geometry_lod(lod)
        (data_dir / f"geom-{lod}.bin").write_bytes(raw)
        print(f"  - geom-{lod}.bin: {len(raw)/1024:.1f} KB")

    # 3. routing.json (all stations including junctions, all routable/future features, compiled routes, split edges)
    stations_compact = [
        [
            s.id,
            s.name,
            s.telecode,
            s.rank,
            round(s.x, 4),
            round(s.y, 4),
            1 if s.is_junction else 0,
        ]
        for s in atlas.stations
    ]

    features_compact = []
    display_titles: dict[str, str] = {}
    interval_count = 0
    geom_buf = bytearray()
    geom_buf.extend(struct.pack("<I", 0))  # placeholder

    for f in atlas.features:
        if f.layer >= 3:
            continue
        disp = atlas.display_name(f.name, f.layer)
        if disp != f.name:
            display_titles[f"{f.layer}:{f.name}"] = disp
        ivs = []
        for step, iv in enumerate(f.intervals):
            ivs.append([iv.from_id, iv.to_id, 1 if iv.manual_only else 0, round(iv.length, 4)])
            # Pack polylines for routing-geom.bin
            polys = iv.polylines
            geom_buf.extend(struct.pack("<III", f.id, step, len(polys)))
            for poly in polys:
                geom_buf.extend(struct.pack("<I", len(poly)))
                for px, py in poly:
                    geom_buf.extend(struct.pack("<ii", int(round(px * 100.0)), int(round(py * 100.0))))
            interval_count += 1
        features_compact.append({
            "id": f.id,
            "layer": f.layer,
            "name": f.name,
            "title": atlas.feature_title(f),
            "gdName": f.gd_name,
            "subname": f.subname,
            "isUnopened": 1 if f.is_unopened else 0,
            "accessOnly": 1 if f.access_only else 0,
            "onDiagram": 1 if f.on_diagram else 0,
            "gdExtra": 1 if f.gd_extra else 0,
            "shenzhen": 1 if f.shenzhen else 0,
            "shenzhenExtension": 1 if f.shenzhen_extension else 0,
            "stopIds": list(f.stop_ids),
            "iv": ivs,
        })

    struct.pack_into("<I", geom_buf, 0, interval_count)
    (data_dir / "routing-geom.bin").write_bytes(bytes(geom_buf))
    print(f"  - routing-geom.bin: {len(geom_buf)/1024:.1f} KB ({interval_count} intervals)")

    routes_out = []
    for group_name, prof_list in (
        ("corridor", atlas.corridor_profiles),
        ("route", atlas.route_profiles),
        ("junction", atlas.junction_profiles),
    ):
        for p in prof_list:
            rr = atlas.routes.get(p.key)
            routes_out.append({
                "group": group_name,
                "key": p.key,
                "name": p.name,
                "title": p.title,
                "codes": list(p.codes),
                "first": p.first,
                "last": p.last,
                "compiled": rr is not None,
                "stationIds": list(rr.station_ids) if rr else [],
                "edges": [[e.line, e.step] for e in rr.edges] if rr else [],
            })

    split_edges_out = {
        k: [[e.line, e.step] for e in edges]
        for k, edges in atlas.split_edges.items()
    }

    # Pre-build map-level feature metadata for searchLines parity (includes merged fragment pairs)
    map_lines_out = []
    for f in atlas.map_features:
        if f.kind is None or f.layer >= 3 or f.id in atlas.map_parents:
            continue
        map_lines_out.append({
            "id": f.id,
            "layer": f.layer,
            "name": f.name,
            "title": atlas.feature_title(f),
            "gdName": f.gd_name,
            "subname": f.subname,
            "isUnopened": 1 if f.is_unopened else 0,
            "accessOnly": 1 if f.access_only else 0,
            "stopCount": len(f.stop_ids),
            "stopIds": list(f.stop_ids),
            "sections": [{"name": s.name, "isAccess": 1 if s.is_access else 0, "ids": list(s.ids)} for s in f.sections],
            "bounds": [round(x, 2) for x in f.bounds] if f.bounds else None,
        })

    routing = {
        "version": atlas.version,
        "networkBounds": list(atlas.network_bounds),
        "stations": stations_compact,
        "features": features_compact,
        "mapLines": map_lines_out,
        "routes": routes_out,
        "splitEdges": split_edges_out,
        "corridorAtlas": atlas.corridor_data["atlas"],
        "corridorRemove": atlas.corridor_data["remove"],
        "corridorStationNames": [cs["name"] for cs in atlas.corridor_data["stations"]],
        "mixedTrafficLines": sorted(MIXED_TRAFFIC_LINES),
        "stationAliases": dict(STATION_ALIASES),
        "oldPins": {k: [pt[0], pt[1]] for k, pt in atlas.old_pins.items()},
        "displayTitles": display_titles,
        "stats": meta["stats"],
    }
    routing_bytes = write_json(data_dir / "routing.json", routing)
    print(f"  - routing.json: {routing_bytes/1024:.1f} KB")
    return atlas


def build_timetable_shards(atlas: AtlasEngine) -> None:
    """Split Timetable.sqlite into fast prefix-bucketed static JSON shards."""
    tt_dir = PUBLIC_DIR / "data" / "timetable"
    shards_dir = tt_dir / "shards"
    if shards_dir.exists():
        shutil.rmtree(shards_dir)
    shards_dir.mkdir(parents=True, exist_ok=True)

    # 1. revisions.json
    revisions = sorted(
        json.loads((RAIL_DIR / "Revisions.json").read_text(encoding="utf-8")),
        key=lambda x: x["day"],
        reverse=True,
    )
    rev_bytes = write_json(tt_dir / "revisions.json", revisions)

    db_path = RAIL_DIR / "Timetable.sqlite"
    uri = db_path.as_uri() + "?mode=ro&immutable=1"
    con = sqlite3.connect(uri, uri=True)
    try:
        # 2. calendars.json
        calendars: dict[str, list[int]] = {}
        for cid, dates_s in con.execute("SELECT id, dates FROM calendars"):
            calendars[str(cid)] = [int(x) for x in (dates_s or "").split(",") if x]
        cal_bytes = write_json(tt_dir / "calendars.json", calendars)

        # 3. special.json (overrides + embedded editions from RailRoutes & Junctions)
        overrides = [
            {"number": num, "version": int(ver), "payload": payload}
            for num, ver, payload in con.execute("SELECT number, version, payload FROM overrides")
        ]
        embedded = list(atlas.route_book.get("editions", [])) + list(atlas.junction_book.get("editions", []))
        # Clean whitespace inside embedded edition stop names for consistency
        for ed in embedded:
            if "stops" in ed and isinstance(ed["stops"], list):
                ed = ed  # already in copy from route_book/junction_book
        cleaned_embedded = []
        for ed in embedded:
            ed_copy = dict(ed)
            if isinstance(ed.get("stops"), list):
                ed_copy["stops"] = [
                    [clean_station_name(s[0]), *s[1:]] if isinstance(s, list) and s else s
                    for s in ed["stops"]
                ]
            cleaned_embedded.append(ed_copy)
        sp_bytes = write_json(tt_dir / "special.json", {
            "overrides": overrides,
            "embeddedEditions": cleaned_embedded,
        })

        # 4. Load all runs compactly into memory so we can attach referenced runs to each bucket
        all_runs: dict[int, list[Any]] = {}
        for rid, number, origin, terminal, source, versions_s, cal_id, stops_s in con.execute(
            "SELECT id, number, origin, terminal, source, versions, calendar, stops FROM runs"
        ):
            stops_raw = json.loads(stops_s) if stops_s else []
            if stops_raw:
                stops_clean = [
                    [clean_station_name(s[0]), s[1], s[2], s[3] if len(s) > 3 else None]
                    for s in stops_raw
                ]
            else:
                stops_clean = []
            all_runs[int(rid)] = [
                number,
                clean_station_name(origin),
                clean_station_name(terminal),
                source,
                versions_s or "",
                int(cal_id) if cal_id is not None else None,
                stops_clean,
            ]

        # 5. Group aliases into prefix buckets
        buckets: dict[str, dict[str, list[int]]] = {}
        total_aliases = 0
        for code, rid in con.execute("SELECT code, run FROM aliases"):
            total_aliases += 1
            c_up = str(code).strip().upper()
            b = bucket_for_code(c_up)
            bmap = buckets.setdefault(b, {})
            bmap.setdefault(c_up, []).append(int(rid))
    finally:
        con.close()

    shard_meta: dict[str, Any] = {}
    total_shard_bytes = 0
    max_shard_bytes = 0
    max_shard_name = ""
    for b in sorted(buckets.keys()):
        alias_map = buckets[b]
        needed_rids: set[int] = set()
        for rids in alias_map.values():
            needed_rids.update(rids)
        runs_map = {str(rid): all_runs[rid] for rid in sorted(needed_rids) if rid in all_runs}
        # Re-encode aliases cleanly
        fname = f"{b}.json"
        bsize = write_json(shards_dir / fname, {
            "runs": runs_map,
            "aliases": alias_map,
        })
        total_shard_bytes += bsize
        if bsize > max_shard_bytes:
            max_shard_bytes = bsize
            max_shard_name = fname
        shard_meta[b] = {
            "file": f"shards/{fname}",
            "bytes": bsize,
            "aliases": len(alias_map),
            "runs": len(runs_map),
        }

    manifest = {
        "version": atlas.version,
        "totalRuns": len(all_runs),
        "totalAliases": total_aliases,
        "shardCount": len(shard_meta),
        "totalBytes": total_shard_bytes + cal_bytes + sp_bytes + rev_bytes,
        "shardsBytes": total_shard_bytes,
        "calendarsBytes": cal_bytes,
        "specialBytes": sp_bytes,
        "revisionsBytes": rev_bytes,
        "shards": shard_meta,
    }
    man_bytes = write_json(tt_dir / "manifest.json", manifest)
    print(
        f"[OK] Timetable shards: {len(shard_meta)} shards, total={total_shard_bytes/1024/1024:.2f} MB "
        f"(largest: {max_shard_name} = {max_shard_bytes/1024/1024:.2f} MB), "
        f"calendars={cal_bytes/1024:.1f} KB, special={sp_bytes/1024:.1f} KB, "
        f"revisions={rev_bytes/1024:.1f} KB, manifest={man_bytes/1024:.1f} KB"
    )


def build_ocr_models() -> None:
    """Copy PP-OCRv4 ONNX models and extract embedded character dict (loaded on demand only)."""
    src_dir = Path(rapidocr_onnxruntime.__file__).resolve().parent / "models"
    out_dir = PUBLIC_DIR / "data" / "ocr"
    out_dir.mkdir(parents=True, exist_ok=True)
    for name in (
        "ch_PP-OCRv4_det_infer.onnx",
        "ch_PP-OCRv4_rec_infer.onnx",
        "ch_ppocr_mobile_v2.0_cls_infer.onnx",
    ):
        src = src_dir / name
        dst = out_dir / name
        shutil.copy2(src, dst)
        print(f"  - ocr/{name}: {dst.stat().st_size/1024/1024:.2f} MB")

    rec_path = out_dir / "ch_PP-OCRv4_rec_infer.onnx"
    sess = ort.InferenceSession(str(rec_path), providers=["CPUExecutionProvider"])
    meta = sess.get_modelmeta().custom_metadata_map
    chars_raw = meta.get("character", "")
    if not chars_raw:
        raise RuntimeError("Missing 'character' metadata inside ch_PP-OCRv4_rec_infer.onnx")
    keys_path = out_dir / "ppocr_keys_v1.txt"
    keys_path.write_text(chars_raw, encoding="utf-8", newline="\n")
    line_count = len(chars_raw.splitlines())
    print(f"  - ocr/ppocr_keys_v1.txt: {line_count} characters ({keys_path.stat().st_size/1024:.1f} KB)")
    print("[OK] OCR models prepared (on-demand only, excluded from initial load)")


def verify_file_limits() -> None:
    limit = 25 * 1024 * 1024  # Cloudflare Pages 25 MB per-file limit
    oversized = []
    total = 0
    count = 0
    for p in PUBLIC_DIR.rglob("*"):
        if p.is_file():
            sz = p.stat().st_size
            total += sz
            count += 1
            if sz >= limit:
                oversized.append((p, sz))
    print(f"[OK] Total generated files: {count}, total size: {total/1024/1024:.2f} MB")
    if oversized:
        for p, sz in oversized:
            print(f"[ERROR] Exceeds 25 MB Cloudflare limit: {p} ({sz/1024/1024:.2f} MB)")
        sys.exit(1)


def main() -> None:
    t_start = time.perf_counter()
    print("=== Building static data & assets for 《铁道纪行》 PWA ===")
    build_inverted_icons()
    build_webp_assets()
    atlas = build_map_and_routing()
    build_timetable_shards(atlas)
    build_ocr_models()
    verify_file_limits()
    print(f"=== Done in {time.perf_counter() - t_start:.2f}s ===")


if __name__ == "__main__":
    main()
