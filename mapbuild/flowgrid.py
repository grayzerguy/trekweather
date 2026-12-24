#!/usr/bin/env python3
"""
בונה רשת כיווני זרימה (D8) ושטחי היקוות לאזור ישראל ממודל גבהים פתוח, בשביל אזהרת "גשם במעלה האגן".

המקור: אריחי גובה של Mapterhorn (terrarium, זום 9, כ-130 מ' לתא בקו רוחב 31).
השיטה: Priority-Flood (Barnes ואחרים, 2014): מציפים מהשוליים פנימה לפי גובה, וכל תא מתנקז אל התא
שממנו הוצף. כך שקעים במודל הגבהים מתמלאים ואין תאים בלי מוצא. ים המלח הוא מוצא בפני עצמו,
אחרת הבקעה כולה הייתה "מתמלאת" עד גובה פני הים והנחלים היורדים אליה היו נמחקים.

הפלט: קובץ gzip עם אורך כותרת (4 בייטים), כותרת JSON, ואחריה בייט לכל תא: כיוון הזרימה (0-7, או 255 למוצא).
זהו חישוב ממודל גבהים ולא מיפוי רשמי של אגני ניקוז.

שימוש: flowgrid.py <תיקיית אריחים> <קובץ פלט>
"""
import gzip, heapq, io, json, os, struct, sys, time, urllib.request
import numpy as np
from PIL import Image

Z = 9
TILE = 512
X0, X1 = 303, 308      # אריחים, כולל: קו אורך 33.05 עד 37.27
Y0, Y1 = 204, 212      # קו רוחב 34.3 עד 28.6
DEAD_SEA_MAX_ELE = -415.0  # כל מה שמתחת לזה באזור ים המלח הוא מוצא
URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'
# שכנים: מזרח, דרום-מזרח, דרום, דרום-מערב, מערב, צפון-מערב, צפון, צפון-מזרח
DX = (1, 1, 0, -1, -1, -1, 0, 1)
DY = (0, 1, 1, 1, 0, -1, -1, -1)


def load_dem(tile_dir):
    w, h = (X1 - X0 + 1) * TILE, (Y1 - Y0 + 1) * TILE
    dem = np.zeros((h, w), dtype=np.float32)
    for ty in range(Y0, Y1 + 1):
        for tx in range(X0, X1 + 1):
            path = os.path.join(tile_dir, f'{Z}-{tx}-{ty}.webp')
            if not os.path.exists(path):
                req = urllib.request.Request(URL.format(z=Z, x=tx, y=ty), headers={'User-Agent': 'trekweather-mapbuild (github.com/grayzerguy/trekweather)'})
                for attempt in range(4):
                    try:
                        with urllib.request.urlopen(req, timeout=60) as r:
                            data = r.read()
                        break
                    except Exception:
                        if attempt == 3:
                            raise
                        time.sleep(3 * (attempt + 1))
                with open(path, 'wb') as f:
                    f.write(data)
            rgb = np.asarray(Image.open(path).convert('RGB'), dtype=np.float32)
            if rgb.shape[:2] != (TILE, TILE):
                raise SystemExit(f'tile {tx}/{ty}: unexpected size {rgb.shape}')
            ele = rgb[:, :, 0] * 256 + rgb[:, :, 1] + rgb[:, :, 2] / 256 - 32768
            dem[(ty - Y0) * TILE:(ty - Y0 + 1) * TILE, (tx - X0) * TILE:(tx - X0 + 1) * TILE] = ele
    return dem


def open_sea(dem):
    """תאי ים: גובה אפס ומטה, מחוברים לשולי הרשת דרך תאים כאלה. בקעת הירדן נמוכה מאפס אבל אינה מחוברת לשוליים."""
    low = dem <= 0.5
    sea = np.zeros_like(low)
    sea[0, :] = low[0, :]; sea[-1, :] = low[-1, :]; sea[:, 0] = low[:, 0]; sea[:, -1] = low[:, -1]
    while True:
        grown = sea.copy()
        grown[1:, :] |= sea[:-1, :]; grown[:-1, :] |= sea[1:, :]; grown[:, 1:] |= sea[:, :-1]; grown[:, :-1] |= sea[:, 1:]
        grown &= low
        if grown.sum() == sea.sum():
            return sea
        sea = grown


def flow(dem):
    h, w = dem.shape
    n = h * w
    ele = dem.ravel().tolist()
    direction = bytearray([255]) * n
    done = bytearray(n)
    order = []
    heap = []
    # מוצאים: שולי הרשת וים המלח
    seeds = set()
    for x in range(w):
        seeds.add(x); seeds.add((h - 1) * w + x)
    for y in range(h):
        seeds.add(y * w); seeds.add(y * w + w - 1)
    seeds.update(np.flatnonzero(dem.ravel() < DEAD_SEA_MAX_ELE).tolist())
    seeds.update(np.flatnonzero(open_sea(dem).ravel()).tolist())
    for i in seeds:
        done[i] = 1
        heap.append((ele[i], i))
    heapq.heapify(heap)
    push, pop = heapq.heappush, heapq.heappop
    while heap:
        e, i = pop(heap)
        order.append(i)
        x = i % w
        y = i // w
        for k in range(8):
            nx = x + DX[k]
            ny = y + DY[k]
            if nx < 0 or ny < 0 or nx >= w or ny >= h:
                continue
            j = ny * w + nx
            if done[j]:
                continue
            done[j] = 1
            direction[j] = (k + 4) & 7  # השכן מתנקז חזרה אל התא הזה
            ej = ele[j]
            push(heap, (ej if ej > e else e, j))  # תא בתוך שקע מקבל את גובה סף ההצפה
    # צבירה: עוברים מהגבוה לנמוך ומעבירים את הסכום במורד
    acc = np.ones(n, dtype=np.int64)
    acc_l = acc.tolist()
    for i in reversed(order):
        d = direction[i]
        if d == 255:
            continue
        j = i + DY[d] * w + DX[d]
        acc_l[j] += acc_l[i]
    return np.frombuffer(bytes(direction), dtype=np.uint8).reshape(h, w), np.asarray(acc_l, dtype=np.int64).reshape(h, w)


def main():
    tile_dir, out = sys.argv[1], sys.argv[2]
    os.makedirs(tile_dir, exist_ok=True)
    t0 = time.time()
    dem = load_dem(tile_dir)
    print('dem', dem.shape, 'min', float(dem.min()), 'max', float(dem.max()), f'{time.time() - t0:.0f}s', flush=True)
    direction, acc = flow(dem)
    print('flow done', f'{time.time() - t0:.0f}s', 'max acc cells', int(acc.max()), flush=True)
    h, w = direction.shape
    header = json.dumps({
        'format': 'trekweather-flow-1', 'z': Z, 'tile': TILE, 'x0': X0 * TILE, 'y0': Y0 * TILE, 'w': w, 'h': h,
        'outlet': 255, 'deadSeaMaxEle': DEAD_SEA_MAX_ELE,
        'source': 'Mapterhorn terrain tiles (Copernicus DEM and others, see mapterhorn.com/attribution)',
        'method': 'D8 by priority-flood; computed, not an official drainage map',
        'builtAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }).encode()
    raw = struct.pack('<I', len(header)) + header + direction.tobytes()
    with open(out, 'wb') as f:
        f.write(gzip.compress(raw, 9, mtime=0))
    if os.environ.get('FLOW_DEBUG'):
        np.save(out + '.acc.npy', acc)
    print('wrote', out, os.path.getsize(out), 'bytes', f'{time.time() - t0:.0f}s')


if __name__ == '__main__':
    main()
