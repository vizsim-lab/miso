"""Test-Archiv wie das Zensus-Raster erzeugen: Vektorkacheln auf z10–11, Ebene "rasters-polys",
Eigenschaft "Einwohner". Zellen, die über eine Kachelgrenze reichen, stehen in beiden Kacheln
(wie der Randpuffer echter Kacheln) – damit lässt sich prüfen, dass nichts doppelt gezählt wird.

Erzeugt population-test.pmtiles und population-test.json (alle Zellen einmal: [lng, lat, Einwohner]).
Aufruf (einmalig, Ergebnis liegt im Repo):
    pip install pmtiles mapbox-vector-tile shapely
    python3 tests/fixtures/make-population-pmtiles.py tests/fixtures
"""
import gzip
import json
import math
import os
import sys

import mapbox_vector_tile
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from shapely.geometry import Polygon

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
BBOX = (13.30, 52.47, 13.52, 52.58)  # lng/lat
CELL_LNG, CELL_LAT = 0.006, 0.0036   # ~400 m
POPS = [0, 5, 30, 80, 300, 1200, 2500]


def to_px(lng, lat, z):
    n = 2 ** z
    x = (lng + 180) / 360 * n
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def cells():
    i = 0
    lng = BBOX[0]
    while lng < BBOX[2] - 1e-9:
        lat = BBOX[1]
        while lat < BBOX[3] - 1e-9:
            yield (lng, lat, POPS[i % len(POPS)])
            i += 1
            lat += CELL_LAT
        lng += CELL_LNG


tiles = {}
for z in (10, 11):
    x0, y0 = to_px(BBOX[0], BBOX[3], z)
    x1, y1 = to_px(BBOX[2], BBOX[1], z)
    for tx in range(int(x0), int(x1) + 1):
        for ty in range(int(y0), int(y1) + 1):
            feats = []
            for lng, lat, pop in cells():
                corners = [(lng, lat), (lng + CELL_LNG, lat), (lng + CELL_LNG, lat + CELL_LAT), (lng, lat + CELL_LAT)]
                pts = [((px - tx) * 4096, (py - ty) * 4096) for px, py in (to_px(a, b, z) for a, b in corners)]
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
                if max(xs) > 0 and min(xs) < 4096 and max(ys) > 0 and min(ys) < 4096:
                    feats.append({'geometry': Polygon(pts), 'properties': {'Einwohner': pop, 'PLZ': '12345'}})
            if feats:
                data = mapbox_vector_tile.encode([{'name': 'rasters-polys', 'features': feats}],
                                                 default_options={'y_coord_down': True, 'extents': 4096})
                tiles[zxy_to_tileid(z, tx, ty)] = gzip.compress(data)

with open(os.path.join(OUT, 'population-test.pmtiles'), 'wb') as f:
    w = Writer(f)
    for tid in sorted(tiles):
        w.write_tile(tid, tiles[tid])
    w.finalize({
        'tile_type': TileType.MVT, 'tile_compression': Compression.GZIP,
        'min_zoom': 10, 'max_zoom': 11,
        'min_lon_e7': int(BBOX[0] * 1e7), 'min_lat_e7': int(BBOX[1] * 1e7),
        'max_lon_e7': int(BBOX[2] * 1e7), 'max_lat_e7': int(BBOX[3] * 1e7),
        'center_zoom': 11, 'center_lon_e7': int(13.41 * 1e7), 'center_lat_e7': int(52.52 * 1e7)
    }, {'vector_layers': [{'id': 'rasters-polys', 'fields': {'Einwohner': 'Number', 'PLZ': 'String'}, 'minzoom': 10, 'maxzoom': 11}]})

with open(os.path.join(OUT, 'population-test.json'), 'w') as f:
    json.dump([[round(lng + CELL_LNG / 2, 7), round(lat + CELL_LAT / 2, 7), pop] for lng, lat, pop in cells()], f)

print('Kacheln:', len(tiles))
