#!/usr/bin/env python3
"""서울 자치구 경계선(지도 표시용) → seoul-now/bus/data/gu.geojson

행정동 경계(admdongkor, 커밋·SHA-256 고정, bus_foreigner와 같은 파일)를 구 단위로 합친다.
같은 구 안의 이웃 동이 함께 쓰는 변(두 번 나오는 선분)을 지우면 구의 바깥 테두리만 남는다.
결과는 경계선(MultiLineString)과 구 이름 표시 위치(label)뿐이다.

사용: python3 analysis/build_gu_boundary.py [경계 파일 경로]   (경로가 없으면 내려받아 해시 검증)
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bus_foreigner as bf  # noqa: E402

OUT_PATH = Path(__file__).resolve().parent.parent / "bus" / "data" / "gu.geojson"
ROUND = 7            # 좌표 비교 자리수(약 1cm)
SIMPLIFY_TOL = 0.0002  # 경계선 단순화(도, 약 20m)


def load_raw(path: str | None) -> dict:
    raw = Path(path).read_bytes() if path else bf.http_get(bf.BOUNDARY_URL, 80 * 1024 * 1024, "boundary")
    if hashlib.sha256(raw).hexdigest() != bf.BOUNDARY_SHA256:
        raise SystemExit("boundary hash mismatch")
    return json.loads(raw.decode("utf-8"))


def gu_outlines(features: list[dict]) -> dict[str, dict]:
    """구 코드 → {name, lines, label}. 선분 상쇄로 구 바깥 테두리를 구한다."""
    edges = defaultdict(lambda: defaultdict(int))   # gu -> {(p, q) 정규화: 횟수}
    names, acc = {}, defaultdict(lambda: [0.0, 0.0, 0.0])   # 이름, 면적 가중 중심 [Σa·x, Σa·y, Σa]
    for f in features:
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        code = str(p.get("adm_cd2", ""))[:5]
        if not code.startswith("11") or len(code) != 5:
            continue
        parts = str(p.get("adm_nm", "")).split()
        if len(parts) >= 2:
            names[code] = parts[1]
        polys = g.get("coordinates") if g.get("type") == "MultiPolygon" else [g.get("coordinates")]
        for poly in polys or []:
            for ri, ring in enumerate(poly or []):
                pts = [(round(x, ROUND), round(y, ROUND)) for x, y, *_ in ring]
                for a, b in zip(pts, pts[1:]):
                    if a != b:
                        edges[code][(a, b) if a < b else (b, a)] += 1
                if ri == 0 and len(pts) > 3:   # 바깥 고리 면적·중심(구 이름 위치)
                    s = cx = cy = 0.0
                    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
                        c = x1 * y2 - x2 * y1
                        s += c; cx += (x1 + x2) * c; cy += (y1 + y2) * c
                    if s:
                        a = abs(s) / 2
                        acc[code][0] += a * cx / (3 * s); acc[code][1] += a * cy / (3 * s); acc[code][2] += a
    out = {}
    for code, es in edges.items():
        outer = [e for e, n in es.items() if n == 1]   # 한 번만 나온 선분 = 구 경계
        lines = chain(outer)
        lines = [bf.simplify(ln, SIMPLIFY_TOL) if len(ln) > 3 else ln for ln in lines]
        lines = [[[round(x, 5), round(y, 5)] for x, y in ln] for ln in lines if len(ln) >= 2]
        a = acc[code]
        label = [round(a[0] / a[2], 5), round(a[1] / a[2], 5)] if a[2] else None
        out[code] = {"name": names.get(code, code), "lines": lines, "label": label}
    return out


def chain(segments: list[tuple]) -> list[list]:
    """선분들을 이어 폴리라인으로."""
    adj = defaultdict(list)
    for a, b in segments:
        adj[a].append(b); adj[b].append(a)
    used, lines = set(), []
    def key(a, b):
        return (a, b) if a < b else (b, a)
    for a, b in segments:
        if key(a, b) in used:
            continue
        used.add(key(a, b))
        line = [a, b]
        for forward in (True, False):   # 양 끝으로 늘림
            while True:
                end = line[-1] if forward else line[0]
                nxt = next((n for n in adj[end] if key(end, n) not in used), None)
                if nxt is None:
                    break
                used.add(key(end, nxt))
                if forward:
                    line.append(nxt)
                else:
                    line.insert(0, nxt)
        lines.append([list(p) for p in line])
    return lines


def main() -> int:
    data = load_raw(sys.argv[1] if len(sys.argv) > 1 else None)
    gus = gu_outlines(data.get("features") or [])
    feats = [{"type": "Feature", "properties": {"code": c, "name": v["name"], "label": v["label"]},
              "geometry": {"type": "MultiLineString", "coordinates": v["lines"]}} for c, v in sorted(gus.items())]
    gj = {"type": "FeatureCollection", "source": bf.BOUNDARY_VERSION, "features": feats}
    bf.write_atomic(OUT_PATH, gj)
    print(f"Saved {len(feats)} districts, {sum(len(f['geometry']['coordinates']) for f in feats)} lines, "
          f"{OUT_PATH.stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
