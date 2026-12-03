import sys
from PIL import Image, ImageFilter
import numpy as np

src, out = sys.argv[1], sys.argv[2]

GRASS = [
    ('grass_medium_01', (200, 765, 485, 872)),
    ('grass_medium_01', (600, 770, 832, 862)),
    ('grass_medium_01', (30, 890, 200, 990)),
    ('grass_medium_01', (292, 905, 510, 992)),
    ('grass_medium_01', (590, 880, 800, 1020)),
    ('grass_bermuda_01', (49, 426, 193, 557)),
    ('grass_bermuda_01', (283, 411, 473, 554)),
    ('grass_bermuda_01', (548, 366, 736, 562)),
    ('grass_bermuda_01', (793, 326, 961, 564)),
    ('grass_bermuda_01', (42, 160, 319, 298)),
    ('grass_bermuda_01', (695, 109, 973, 246)),
    ('grass_bermuda_01', (545, 29, 682, 239)),
]
ACCENTS = [
    ('celandine_01', (287, 755, 420, 895)),
    ('celandine_01', (462, 829, 581, 953)),
    ('celandine_01', (60, 840, 210, 990)),
    ('celandine_01', (25, 15, 220, 200)),
    ('celandine_01', (441, 52, 612, 230)),
    ('celandine_01', (575, 302, 726, 448)),
    ('celandine_01', (190, 488, 338, 630)),
    ('celandine_01', (765, 130, 980, 338)),
]

cache = {}

def load(name):
    if name not in cache:
        d = Image.open(f'{src}/{name}_diff_1k.jpg').convert('RGB')
        a = Image.open(f'{src}/{name}_alpha_1k.jpg').convert('L')
        cache[name] = (d, a)
    return cache[name]

def keep_main(alpha):
    a = np.array(alpha)
    solid = a > 128
    h, w = solid.shape
    lab = np.zeros(solid.shape, np.int32)
    best, best_n, cur = 0, 0, 0
    for y in range(h):
        for x in range(w):
            if solid[y, x] and not lab[y, x]:
                cur += 1
                stack = [(y, x)]
                lab[y, x] = cur
                n = 0
                while stack:
                    cy, cx = stack.pop()
                    n += 1
                    for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                        if 0 <= ny < h and 0 <= nx < w and solid[ny, nx] and not lab[ny, nx]:
                            lab[ny, nx] = cur
                            stack.append((ny, nx))
                if n > best_n:
                    best, best_n = cur, n
    grow = Image.fromarray(((lab == best) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5))
    return Image.fromarray(np.minimum(a, np.array(grow)).astype(np.uint8))

def place(atlas, alpha_atlas, name, box, cell, anchor_bottom, isolate):
    d, a = load(name)
    cd, ca = d.crop(box), a.crop(box)
    if isolate:
        ca = keep_main(ca)
    cx, cy, cw, ch = cell
    pad = 6
    s = min((cw - 2 * pad) / cd.width, (ch - 2 * pad) / cd.height)
    nw, nh = max(1, round(cd.width * s)), max(1, round(cd.height * s))
    cd = cd.resize((nw, nh), Image.LANCZOS)
    ca = ca.resize((nw, nh), Image.LANCZOS)
    ox = cx + (cw - nw) // 2
    oy = cy + ch - pad - nh if anchor_bottom else cy + (ch - nh) // 2
    atlas.paste(cd, (ox, oy))
    alpha_atlas.paste(ca, (ox, oy))

atlas = Image.new('RGB', (1024, 1024), (0, 0, 0))
alpha = Image.new('L', (1024, 1024), 0)
for i, (name, box) in enumerate(GRASS):
    place(atlas, alpha, name, box, ((i % 4) * 256, (i // 4) * 128, 256, 128), True, False)
for i, (name, box) in enumerate(ACCENTS):
    place(atlas, alpha, name, box, ((i % 4) * 256, 512 + (i // 4) * 256, 256, 256), False, True)

rgb = np.array(atlas).astype(np.float32)
w = (np.array(alpha).astype(np.float32) / 255.0) ** 2
w = (w > 0.3).astype(np.float32)
acc = rgb * w[..., None]
wt = w.copy()
fill = rgb.copy()
known = w > 0
def box(img, r):
    for axis in (0, 1):
        c = np.cumsum(np.pad(img, [(r + 1, r) if i == axis else (0, 0) for i in range(img.ndim)], mode='edge'), axis=axis)
        n = img.shape[axis]
        img = (np.take(c, range(2 * r + 1, 2 * r + 1 + n), axis=axis) - np.take(c, range(0, n), axis=axis)) / (2 * r + 1)
    return img

for radius in (2, 4, 8, 16, 32, 64):
    blur_c = box(acc, radius)
    blur_w = box(wt, radius)
    ok = (blur_w > 1e-4) & ~known
    fill[ok] = blur_c[ok] / blur_w[ok, None]
    known = known | ok
out_img = Image.fromarray(np.clip(fill, 0, 255).astype(np.uint8)).convert('RGBA')
out_img.putalpha(alpha)
out_img.save(out, 'WEBP', quality=88, alpha_quality=100, method=6)
print('saved', out)
