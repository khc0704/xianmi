import numpy as np

import bpy


def hex_srgb(h):
    return np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)], np.float32)


def srgb_to_linear(c):
    c = np.clip(np.asarray(c, np.float32), 0, 1)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(np.asarray(c, np.float32), 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def ss(e0, e1, x):
    t = np.clip((np.asarray(x, np.float32) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    t = np.asarray(t, np.float32)
    if t.ndim and t.shape[-1] != 1 and np.ndim(a) > t.ndim:
        t = t[..., None]
    return a * (1 - t) + np.asarray(b, np.float32) * t


def pixels(img):
    img.colorspace_settings.name = 'Non-Color'
    w, h = img.size
    out = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(out)
    return out.reshape(h, w, 4)


def to_image(name, rgba):
    h, w = rgba.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=True)
    img.colorspace_settings.name = 'sRGB'
    img.pixels.foreach_set(np.clip(rgba, 0, 1).astype(np.float32).ravel())
    img.pack()
    return img


def save_png(path, rgba):
    h, w = rgba.shape[:2]
    if rgba.shape[2] == 3:
        rgba = np.concatenate([rgba, np.ones((h, w, 1), np.float32)], 2)
    img = bpy.data.images.new('tmp', w, h, alpha=True)
    img.colorspace_settings.name = 'sRGB'
    img.pixels.foreach_set(np.clip(rgba, 0, 1).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)



def luminance(rgb):
    return rgb[..., :3] @ np.array([0.2126, 0.7152, 0.0722], np.float32)


def saturation(rgb):
    mx, mn = rgb[..., :3].max(-1), rgb[..., :3].min(-1)
    return (mx - mn) / np.maximum(mx, 1e-5)


def gradient_map(t, stops):
    cols = np.array([hex_srgb(s) if isinstance(s, str) else s for s in stops], np.float32)
    x = np.clip(np.asarray(t, np.float32), 0, 1) * (len(cols) - 1)
    i = np.minimum(np.floor(x).astype(int), len(cols) - 2)
    f = (x - i)[..., None]
    return cols[i] * (1 - f) + cols[i + 1] * f


def blur(img, passes=2):
    for _ in range(passes):
        img = (img + np.roll(img, 1, 0) + np.roll(img, -1, 0) + np.roll(img, 1, 1) + np.roll(img, -1, 1)) / 5
    return img


def box(img, r, axis):
    n = img.shape[axis]
    pad = [(0, 0)] * img.ndim
    pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(img, pad, mode='edge'), axis=axis, dtype=np.float64)
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
    lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(np.float32)


def soft_blur(img, radius):
    r = max(1, int(round(radius / 1.7)))
    for _ in range(3):
        img = box(box(img, r, 0), r, 1)
    return img


def masked_blur(img, mask, radius):
    m = mask.astype(np.float32)
    num = soft_blur(img * m[..., None] if img.ndim == 3 else img * m, radius)
    den = soft_blur(m, radius)
    den = den[..., None] if img.ndim == 3 else den
    return num / np.maximum(den, 1e-4)


def dilate(img, mask, passes=6):
    img = img.copy()
    mask = mask.copy()
    for _ in range(passes):
        acc = np.zeros_like(img)
        cnt = np.zeros(mask.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            m = np.roll(np.roll(mask, dy, 0), dx, 1)
            acc += np.roll(np.roll(img, dy, 0), dx, 1) * m[..., None]
            cnt += m
        grow = (cnt > 0) & ~mask
        img[grow] = acc[grow] / cnt[grow][:, None]
        mask = mask | grow
    return img, mask


def sample(img, uv, wrap=False):
    h, w = img.shape[:2]
    fx = uv[..., 0] * w - 0.5
    fy = uv[..., 1] * h - 0.5
    x0, y0 = np.floor(fx).astype(int), np.floor(fy).astype(int)
    ax, ay = (fx - x0)[..., None], (fy - y0)[..., None]
    if wrap:
        X0, X1, Y0, Y1 = x0 % w, (x0 + 1) % w, y0 % h, (y0 + 1) % h
    else:
        X0, X1 = np.clip(x0, 0, w - 1), np.clip(x0 + 1, 0, w - 1)
        Y0, Y1 = np.clip(y0, 0, h - 1), np.clip(y0 + 1, 0, h - 1)
    return img[Y0, X0] * (1 - ax) * (1 - ay) + img[Y0, X1] * ax * (1 - ay) + img[Y1, X0] * (1 - ax) * ay + img[Y1, X1] * ax * ay


def rasterize(size, tri_uv, tri_p, pad=0.02):
    w, h = size if isinstance(size, tuple) else (size, size)
    P = np.zeros((h, w, tri_p.shape[-1]), np.float32)
    owner = np.full((h, w), -1, np.int64)
    px = tri_uv * np.array([w, h]) - 0.5
    for t in range(len(px)):
        a, b, c = px[t]
        lo = np.maximum(np.floor(px[t].min(0)).astype(int), 0)
        hi = np.minimum(np.ceil(px[t].max(0)).astype(int), [w - 1, h - 1])
        det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if hi[0] < lo[0] or hi[1] < lo[1] or abs(det) < 1e-12:
            continue
        xs, ys = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        l0 = ((b[1] - c[1]) * (xs - c[0]) + (c[0] - b[0]) * (ys - c[1])) / det
        l1 = ((c[1] - a[1]) * (xs - c[0]) + (a[0] - c[0]) * (ys - c[1])) / det
        inside = (l0 >= -pad) & (l1 >= -pad) & (1 - l0 - l1 >= -pad)
        p = l0[..., None] * tri_p[t, 0] + l1[..., None] * tri_p[t, 1] + (1 - l0 - l1)[..., None] * tri_p[t, 2]
        P[ys[inside], xs[inside]] = p[inside]
        owner[ys[inside], xs[inside]] = t
    return P, owner



def resize(img, size):
    w, h = size
    fy, fx = img.shape[0] / h, img.shape[1] / w
    k = int(min(fx, fy))
    if k > 1:
        H, W = img.shape[0] // k * k, img.shape[1] // k * k
        img = img[:H, :W].reshape(H // k, k, W // k, k, -1).mean((1, 3))
    v, u = np.meshgrid((np.arange(h) + 0.5) / h, (np.arange(w) + 0.5) / w, indexing='ij')
    return sample(img, np.stack([u, v], -1)).astype(np.float32)


def skyline_pack(sizes, width, gap=4, step=2):
    order = sorted(range(len(sizes)), key=lambda i: -sizes[i][1] * sizes[i][0])
    sky = np.zeros(width, int)
    out = [None] * len(sizes)
    for i in order:
        w, h = sizes[i][0] + gap, sizes[i][1] + gap
        best = None
        for x in range(0, width - w + gap + 1, step):
            y = sky[x:x + w].max()
            if best is None or y < best[1]:
                best = (x, y)
        x, y = best
        sky[x:x + w] = y + h
        out[i] = (x, y)
    return out, int(sky.max()) - gap


def toon_material(name, image, alpha=False, shade=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = nodes['Principled BSDF']
    tex = nodes.new('ShaderNodeTexImage')
    tex.image = image
    mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 1.0
    if alpha:
        mat.node_tree.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    if shade:
        mat['shade'] = shade
    return mat
