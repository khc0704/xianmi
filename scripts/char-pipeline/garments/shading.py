import json
import os

import numpy as np

from atlas import load_image
from fitting import normalize, smoothstep
from piece import SURF

PAULDRON_LEATHER = '#4F3826'


def srgb_to_linear(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(np.asarray(c, float), 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def hex_rgb(h):
    return srgb_to_linear([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])


class Library:
    def __init__(self, tex_dir):
        self.manifest = json.load(open(os.path.join(tex_dir, 'manifest.json')))
        self.tex = {}
        for key, info in self.manifest.items():
            maps = {m: load_image(os.path.join(tex_dir, key, f'{m}.jpg'))[..., :3] for m in ('diff', 'nor_gl', 'arm')}
            lum = maps['diff'] @ np.array([0.2126, 0.7152, 0.0722], np.float32)
            maps['lum'] = lum / lum.mean()
            maps['size'] = info['size_mm'][0] / 1000.0
            self.tex[key] = maps

    def sample(self, key, m, xm, ym, scale=1.0):
        t = self.tex[key]
        img = t[m]
        h, w = img.shape[:2]
        fx = (xm / (t['size'] * scale)) * w
        fy = (ym / (t['size'] * scale)) * h
        x0 = np.floor(fx).astype(int)
        y0 = np.floor(fy).astype(int)
        ax, ay = fx - x0, fy - y0
        x0, y0 = x0 % w, y0 % h
        x1, y1 = (x0 + 1) % w, (y0 + 1) % h
        if img.ndim == 2:
            ax, ay = ax, ay
        else:
            ax, ay = ax[:, None], ay[:, None]
        return (img[y0, x0] * (1 - ax) * (1 - ay) + img[y0, x1] * ax * (1 - ay) + img[y1, x0] * (1 - ax) * ay + img[y1, x1] * ax * ay)


def hash3(P, seed=0):
    p = P * np.array([127.1, 311.7, 74.7]) + seed * 17.13
    return np.modf(np.sin(p.sum(-1)) * 43758.5453)[0] % 1.0


def value_noise(P, freq, seed=0):
    q = P * freq
    i = np.floor(q)
    f = q - i
    u = f * f * (3 - 2 * f)
    out = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                corner = i + np.array([dx, dy, dz])
                w = (u[:, 0] if dx else 1 - u[:, 0]) * (u[:, 1] if dy else 1 - u[:, 1]) * (u[:, 2] if dz else 1 - u[:, 2])
                out = out + w * hash3(corner, seed)
    return out


def fbm(P, freq, octaves=3, seed=0):
    out, amp, tot = 0.0, 1.0, 0.0
    for o in range(octaves):
        out = out + amp * value_noise(P, freq * 2 ** o, seed + o)
        tot += amp
        amp *= 0.5
    return out / tot


def polyline_distance(P, poly):
    poly = np.asarray(poly, float)
    a, b = poly[:-1], poly[1:]
    seg = b - a
    L = np.linalg.norm(seg, axis=1)
    cum = np.concatenate([[0], np.cumsum(L)])
    best_d = np.full(len(P), np.inf)
    best_t = np.zeros(len(P))
    for k in range(len(a)):
        ap = P - a[k]
        s = np.clip(ap @ seg[k] / max(L[k] ** 2, 1e-12), 0, 1)
        d = np.linalg.norm(ap - s[:, None] * seg[k], axis=1)
        m = d < best_d
        best_d[m] = d[m]
        best_t[m] = cum[k] + s[m] * L[k]
    return best_d, best_t


def cloud_band(d, t, W, period=0.055):
    c = W / 2
    u = (t % period) / period
    k = np.floor(t / period)
    flip = np.where(k % 2 == 0, 1.0, -1.0)
    wave_y = c + flip * 0.18 * W * np.sin(np.pi * 2 * u)
    line = np.abs(d - wave_y) < 0.0011
    cx = (k + 0.5) * period
    cy = c + flip * 0.22 * W
    dx = t - cx
    dy = (d - cy) * flip
    r = np.hypot(dx, dy)
    ang = np.arctan2(dy, dx)
    a0, b0 = 0.0012, 0.0028
    spiral = np.zeros_like(d, bool)
    for turn in range(3):
        rs = a0 + b0 * (ang + np.pi + 2 * np.pi * turn) / (2 * np.pi) * 2.2
        spiral |= (np.abs(r - rs) < 0.00085) & (rs < 0.011)
    curl2 = np.hypot(t - (cx + period * 0.32), (d - (c - flip * 0.2 * W)) * flip)
    dot = np.abs(curl2 - 0.004) < 0.0009
    edge = (np.abs(d - 0.004) < 0.0011) | (np.abs(d - (W - 0.004)) < 0.0011)
    gold = line | spiral | dot | edge
    return gold, edge


def stitch(d, t, inset, period=0.006, dash=0.0038, width=0.0008):
    on = (np.abs(d - inset) < width) & ((t % period) < dash)
    return on


class Shader:
    def __init__(self, td, pieces, lib, palette, lm):
        self.td = td
        self.pieces = pieces
        self.lib = lib
        self.pal = {k: v for k, v in palette['surfaces'].items()}
        self.lm = lm
        n = len(td['x'])
        self.albedo = np.zeros((n, 3))
        self.rough = np.full(n, 0.7)
        self.metal = np.zeros(n)
        self.height = np.zeros(n)
        self.fabric_n = np.zeros((n, 3))
        self.fabric_n[:, 2] = 1.0
        self.ao = np.ones(n)
        self.xm = td['x'] * td['mpt']
        self.ym = td['y'] * td['mpt']

    def color(self, name):
        return hex_rgb(self.pal[name]['color'])

    def fabric(self, sel, surf, key, contrast=0.35, nscale=1.0, rough=None, scale=1.0):
        c = self.color(surf)
        lum = self.lib.sample(key, 'lum', self.xm[sel], self.ym[sel], scale)
        self.albedo[sel] = c * (1 + contrast * (lum[:, None] - 1))
        arm = self.lib.sample(key, 'arm', self.xm[sel], self.ym[sel], scale)
        base_r = self.pal[surf].get('roughness', 0.7) if rough is None else rough
        self.rough[sel] = np.clip(base_r + (arm[:, 1] - arm[:, 1].mean()) * 0.6, 0.05, 1)
        self.metal[sel] = self.pal[surf].get('metallic', 0.0)
        nrm = self.lib.sample(key, 'nor_gl', self.xm[sel], self.ym[sel], scale) * 2 - 1
        nrm[:, :2] *= nscale
        self.fabric_n[sel] = normalize(nrm)
        self.ao[sel] *= 1 - 0.25 * (1 - arm[:, 0])

    def metal_surface(self, sel, surf, noise_seed=1):
        P = self.td['P'][sel]
        c = self.color(surf)
        n = fbm(P, 60.0, 3, noise_seed)
        scratches = value_noise(P * np.array([1, 1, 8]), 300.0, noise_seed + 5)
        self.albedo[sel] = c * (0.9 + 0.2 * n[:, None])
        self.rough[sel] = np.clip(self.pal[surf].get('roughness', 0.35) + 0.15 * (n - 0.5) + 0.1 * (scratches > 0.8), 0.08, 1)
        self.metal[sel] = self.pal[surf].get('metallic', 0.9)

    def run(self):
        td = self.td
        S = td['surf']
        base = {
            'inner_white': ('rough_linen', 0.25, 0.8),
            'robe_celadon': ('rough_linen', 0.3, 0.9),
            'robe_band': ('crepe_satin', 0.35, 0.8),
            'coat_teal': ('crepe_satin', 0.4, 1.0),
            'coat_band': ('crepe_satin', 0.4, 1.0),
            'trousers': ('rough_linen', 0.35, 1.0),
            'wrap_cloth': ('hessian_380', 0.5, 1.0),
            'leather_dark': ('brown_leather', 0.5, 1.0),
            'leather_brown': ('fabric_leather_02', 0.45, 1.0),
            'boot': ('brown_leather', 0.45, 1.0),
            'cord_red': ('hessian_380', 0.5, 1.0),
        }
        for name, (key, con, ns) in base.items():
            sel = np.nonzero(S == SURF[name])[0]
            if len(sel):
                self.fabric(sel, name, key, con, ns, scale=0.5 if name in ('cord_red',) else 1.0)
        for name in ('gold_trim', 'bronze', 'silver'):
            sel = np.nonzero(S == SURF[name])[0]
            if len(sel):
                self.metal_surface(sel, name)
        self.brocade(np.nonzero(S == SURF['brocade'])[0])
        self.jade(np.nonzero(S == SURF['jade'])[0])
        for pi, p in enumerate(self.pieces):
            sel = np.nonzero(td['piece'] == pi)[0]
            fn = getattr(self, 'piece_' + p.name.split('.')[0], None)
            if fn is not None and len(sel):
                fn(sel, p)
        self.cloth_wear()

    def brocade(self, sel):
        if not len(sel):
            return
        lum = self.lib.sample('floral_jacquard', 'lum', self.xm[sel], self.ym[sel], 0.6)
        arm = self.lib.sample('floral_jacquard', 'arm', self.xm[sel], self.ym[sel], 0.6)
        pattern = smoothstep(1.05, 1.35, lum)
        ground = self.color('brocade')
        gold = hex_rgb('#9C7A3C')
        self.albedo[sel] = ground * (0.85 + 0.3 * lum[:, None]) * (1 - pattern[:, None]) + gold * pattern[:, None]
        self.metal[sel] = 0.55 * pattern
        self.rough[sel] = 0.55 - 0.2 * pattern + 0.1 * (arm[:, 1] - 0.5)
        nrm = self.lib.sample('floral_jacquard', 'nor_gl', self.xm[sel], self.ym[sel], 0.6) * 2 - 1
        self.fabric_n[sel] = normalize(nrm)
        self.height[sel] += 0.0004 * pattern

    def jade(self, sel):
        if not len(sel):
            return
        P = self.td['P'][sel]
        n = fbm(P, 90.0, 4, 11)
        c = self.color('jade')
        self.albedo[sel] = c * (0.75 + 0.5 * n[:, None]) + np.array([0.08, 0.1, 0.06]) * (n[:, None] > 0.62)
        self.rough[sel] = 0.12 + 0.1 * n
        self.metal[sel] = 0.0

    def band_paint(self, sel, d, t, W, ground):
        inside = d < W
        s = sel[inside]
        gold, edge = cloud_band(d[inside], t[inside], W)
        self.albedo[s] = np.where(gold[:, None], hex_rgb('#D4AE57') * (0.85 + 0.3 * hash3(self.td['P'][s] * 900)[:, None]), self.color(ground) * (0.9 + 0.1 * self.albedo[s] / np.maximum(self.albedo[s].mean(1, keepdims=True), 1e-4)))
        self.metal[s] = np.where(gold, 0.85, 0.0)
        self.rough[s] = np.where(gold, 0.32, self.rough[s] * 0.9)
        self.height[s] += np.where(gold, 0.0006 + 0.00012 * np.sin(t[inside] * 2500), 0.0) + np.where(edge, 0.0002, 0.0)
        self.fabric_n[s[gold]] = (0.0, 0.0, 1.0)

    def piece_coat_skirt_f(self, sel, p):
        P = self.td['P'][sel]
        d_hem, t_hem = polyline_distance(P, p.trims[0][1])
        d_edge, t_edge = polyline_distance(P, p.trims[1][1])
        W = 0.06
        use_edge = d_edge < d_hem
        d = np.where(use_edge, d_edge, d_hem)
        t = np.where(use_edge, t_edge, t_hem + 1.0)
        self.band_paint(sel, d, t, W, 'coat_band')

    piece_coat_skirt_b = piece_coat_skirt_f

    def piece_coat_collar(self, sel, p):
        P = self.td['P'][sel]
        d, t = polyline_distance(P, p.path)
        self.band_paint(sel, np.clip(d, 0, 0.0499), t, 0.05, 'coat_band')

    def piece_coat_torso(self, sel, p):
        P = self.td['P'][sel]
        d, t = polyline_distance(P, p.armhole)
        inside = d < 0.012
        s = sel[inside]
        self.albedo[s] = hex_rgb('#D4AE57')
        self.metal[s] = 0.85
        self.rough[s] = 0.3
        self.height[s] += 0.0004 * smoothstep(0.012, 0.009, d[inside])
        self.back_medallion(sel, p)

    def gold(self, s, lift=0.0005):
        self.albedo[s] = hex_rgb('#D4AE57') * (0.85 + 0.3 * hash3(self.td['P'][s] * 900)[:, None])
        self.metal[s] = 0.85
        self.rough[s] = 0.32
        self.height[s] += lift
        self.fabric_n[s] = (0.0, 0.0, 1.0)

    def back_medallion(self, sel, p):
        zc, R = p.medallion
        P = self.td['P'][sel]
        u, v = P[:, 0], P[:, 2] - zc
        r = np.hypot(u, v)
        on = (P[:, 1] > self.lm.cy) & (r < R + 0.003)
        s, u, v, r = sel[on], u[on], v[on], r[on]
        q = np.stack([u, v], 1)
        self.albedo[s] = self.color('coat_band') * (self.albedo[s] / np.maximum(self.color('coat_teal'), 1e-4)).mean(1, keepdims=True)
        heads = [((0.0, 0.041), (0.0, 1.0)), ((0.0, -0.041), (0.0, -1.0)), ((0.041, 0.0), (1.0, 0.0))]
        sdf = np.full(len(s), np.inf)
        for c, o in heads:
            c, o = np.array(c), np.array(o)
            side = np.array([-o[1], o[0]])
            lobes = [(c, 0.0115), (c + side * 0.0115 - o * 0.005, 0.0075), (c - side * 0.0115 - o * 0.005, 0.0075)]
            for lc, lr in lobes:
                sdf = np.minimum(sdf, np.linalg.norm(q - lc, axis=1) - lr)
        fill = sdf < 0
        self.albedo[s[fill]] = self.color('coat_teal') * 1.35
        self.height[s[fill]] += 0.0003
        line = np.abs(sdf) < 0.0011
        curls = np.zeros(len(s), bool)
        for c, o in heads + [((0.011, 0.0), (0.0, 1.0))]:
            d = q - np.array(c)
            rho = np.hypot(d[:, 0], d[:, 1])
            ang = np.arctan2(d[:, 1], d[:, 0])
            for turn in range(2):
                rs = 0.0015 + 0.0016 * (ang + np.pi + 2 * np.pi * turn)
                curls |= (np.abs(rho - rs) < 0.0008) & (rs < 0.0095)
        stem = (np.abs(r - 0.026) < 0.0009) & (np.abs(np.arctan2(v, u)) < 1.2)
        ring = (np.abs(r - R) < 0.0015) | (np.abs(r - (R - 0.0065)) < 0.001)
        self.gold(s[line | curls | stem | ring])

    def piece_sleeve(self, sel, p):
        P = self.td['P'][sel]
        a, ax = p.axis
        along = (P - a) @ ax
        rel = P - (a + along[:, None] * ax)
        up = normalize(np.array([0.0, 0.0, 1.0]) - ax * ax[2])
        side = np.cross(ax, up)
        ang = np.arctan2(rel @ side, rel @ up)
        d = (p.cuff - a[0]) / ax[0] - along
        n = fbm(P, 30.0, 2, 13)
        gather = smoothstep(0.13, 0.015, d)
        self.height[sel] += 0.0017 * gather * np.sin(16 * ang + 4 * n + 40 * d)
        hang = np.clip(-np.cos(ang), 0, None) ** 2 * smoothstep(0.0, 0.08, d) * smoothstep(0.42, 0.25, d)
        self.height[sel] += 0.0013 * hang * np.sin(55 * along + 10 * rel[:, 2] + 3 * n)
        band = d < 0.028
        self.albedo[sel[band]] = self.color('robe_band') * (self.albedo[sel[band]] / np.maximum(self.color('robe_celadon'), 1e-4)).mean(1, keepdims=True)
        self.gold(sel[np.abs(d - 0.026) < 0.0016], 0.0003)

    def piece_robe_skirt_f(self, sel, p):
        P = self.td['P'][sel]
        d, t = polyline_distance(P, p.trims[0][1])
        band = d < 0.055
        self.albedo[sel[band]] = self.color('robe_band') * (self.albedo[sel[band]] / np.maximum(self.color('robe_celadon'), 1e-4)).mean(1, keepdims=True)
        line = (np.abs(d - 0.06) < 0.0025) | (np.abs(d - 0.008) < 0.0015)
        self.albedo[sel[line]] = hex_rgb('#D4AE57')
        self.metal[sel[line]] = 0.8
        self.rough[sel[line]] = 0.35
        self.height[sel[line]] += 0.0003

    piece_robe_skirt_b = piece_robe_skirt_f

    def piece_robe_bib(self, sel, p):
        P = self.td['P'][sel]
        st = self.lm.strokes
        x, z = P[:, 0], P[:, 2]
        lx, lz = st['long'][:, 0], st['long'][:, 2]
        sx, sz = st['short'][:, 0], st['short'][:, 2]
        order = np.argsort(lx)
        above_long = z > np.interp(x, lx[order], lz[order])
        o2 = np.argsort(sx)
        above_short = z > np.interp(x, sx[o2], sz[o2])
        v = above_long & above_short
        self.albedo[sel[v]] = self.color('inner_white') * (self.albedo[sel[v]] / np.maximum(self.color('robe_celadon'), 1e-4)).mean(1, keepdims=True)

    def piece_collar_long(self, sel, p):
        P = self.td['P'][sel]
        d, t = polyline_distance(P, p.stroke)
        robe = self.td['surf'][sel] == SURF['robe_band']
        line = robe & (np.abs(d - 0.039) < 0.0018)
        self.albedo[sel[line]] = hex_rgb('#D4AE57')
        self.metal[sel[line]] = 0.8
        self.rough[sel[line]] = 0.35
        self.height[sel[line]] += 0.0003
        st = robe & stitch(d, t, 0.006, 0.005, 0.003, 0.0006)
        self.albedo[sel[st]] *= 1.3

    piece_collar_short = piece_collar_long

    def piece_sash(self, sel, p):
        S = self.td['surf'][sel]
        gold = S == SURF['gold_trim']
        P = self.td['P'][sel]
        braid = np.sin((P[:, 2] * 900 + np.arctan2(P[:, 0], -P[:, 1]) * 60)) * 0.5 + 0.5
        self.height[sel[gold]] += 0.0003 * braid[gold]
        self.rough[sel[gold]] = 0.28 + 0.15 * braid[gold]

    def leather_edges(self, sel, polylines, stitch_inset=0.0045, wear=0.004):
        P = self.td['P'][sel]
        best = np.full(len(sel), np.inf)
        bt = np.zeros(len(sel))
        for poly in polylines:
            d, t = polyline_distance(P, poly)
            m = d < best
            best[m] = d[m]
            bt[m] = t[m]
        edge = smoothstep(wear, 0.0, best)
        n = fbm(P, 120.0, 2, 3)
        self.albedo[sel] *= (1 + 0.55 * edge * n)[:, None]
        self.rough[sel] = np.clip(self.rough[sel] - 0.15 * edge, 0.1, 1)
        self.height[sel] -= 0.0006 * smoothstep(0.0015, 0.0, best)
        st = stitch(best, bt, stitch_inset)
        self.albedo[sel[st]] = hex_rgb('#8A7458')
        self.height[sel[st]] += 0.00025

    def piece_bracer(self, sel, p):
        P = self.td['P'][sel]
        x0, x1 = p.span
        s = (P[:, 0] - x0) / (x1 - x0)
        best = np.minimum.reduce([np.abs(s - e) * (x1 - x0) for e in (0.0, 1.0, 0.2, 0.3, 0.57, 0.67)])
        n = fbm(P, 120.0, 2, 3)
        edge = smoothstep(0.004, 0.0, best)
        self.albedo[sel] *= (1 + 0.5 * edge * n)[:, None]
        self.height[sel] -= 0.0005 * smoothstep(0.0012, 0.0, best)
        a, ax = p.axis
        rel = P - (a + ax * ((P - a) @ ax)[:, None])
        ang = np.arctan2(-rel[:, 1], rel[:, 2])
        t = ang * 0.04
        st = stitch(best, t, 0.004)
        self.albedo[sel[st]] = hex_rgb('#8A7458')
        top = np.abs(ang) < 0.35
        for lo, hi in ((0.2, 0.3), (0.57, 0.67)):
            buckle = top & (s > lo - 0.01) & (s < hi + 0.01) & (np.abs(ang) < 0.3)
            frame = buckle & ((np.abs(ang) > 0.2) | (s < lo + 0.005) | (s > hi - 0.005))
            self.albedo[sel[frame]] = self.color('bronze')
            self.metal[sel[frame]] = 0.9
            self.rough[sel[frame]] = 0.3
            self.height[sel[frame]] += 0.0012

    def piece_chest_strap(self, sel, p):
        self.leather_edges(sel, p.edges)
        P = self.td['P'][sel]
        c = p.buckle
        d = np.abs(P - c)
        box = (d[:, 0] < 0.022) & (d[:, 2] < 0.026) & (d[:, 1] < 0.05)
        ring = box & ((d[:, 0] > 0.014) | (d[:, 2] > 0.018))
        self.albedo[sel[ring]] = self.color('bronze')
        self.metal[sel[ring]] = 0.9
        self.rough[sel[ring]] = 0.3
        self.height[sel[ring]] += 0.0015

    def piece_belt(self, sel, p):
        self.leather_edges(sel, p.edges)
        P = self.td['P'][sel]
        c = p.buckle
        d = np.abs(P - c)
        box = (d[:, 0] < 0.026) & (np.abs(P[:, 2] - c[2]) < 0.02) & (P[:, 1] < 0)
        ring = box & ((d[:, 0] > 0.018) | (np.abs(P[:, 2] - c[2]) > 0.013))
        self.albedo[sel[ring]] = self.color('bronze')
        self.metal[sel[ring]] = 0.9
        self.rough[sel[ring]] = 0.3
        self.height[sel[ring]] += 0.0015

    def piece_boot(self, sel, p):
        P = self.td['P'][sel]
        sole = P[:, 2] < 0.012
        self.albedo[sel[sole]] *= 0.55
        self.rough[sel[sole]] = 0.85
        welt = np.abs(P[:, 2] - 0.016) < 0.0012
        self.albedo[sel[welt]] = hex_rgb('#5E4A36')
        self.height[sel[welt]] += 0.0003
        top = smoothstep(p.top - 0.02, p.top, P[:, 2])
        self.albedo[sel] *= (1 - 0.25 * top)[:, None]

    def piece_leg_wrap(self, sel, p):
        P = self.td['P'][sel]
        n = fbm(P, 40.0, 3, 9)
        self.albedo[sel] *= (0.85 + 0.3 * n)[:, None]

    def piece_pauldron_0(self, sel, p):
        P = self.td['P'][sel]
        S = self.td['surf'][sel]
        rel = P - p.center
        u = np.arctan2(rel[:, 1], rel[:, 2])
        v = rel[:, 0]
        engr = np.abs(np.sin(u * 9 + np.sin(v * 70) * 1.5)) < 0.08
        main = S == SURF['bronze']
        self.height[sel[main & engr]] -= 0.0004
        self.albedo[sel[main & engr]] *= 0.55
        self.lames_detail(sel, p)

    def lames_detail(self, sel, p):
        P = self.td['P'][sel]
        d, t = polyline_distance(P, p.lower)
        rivet = (np.hypot(d - 0.016, (t % 0.035) - 0.0175) < 0.0035)
        self.albedo[sel[rivet]] = self.color('bronze') * 1.15
        self.metal[sel[rivet]] = 0.9
        self.rough[sel[rivet]] = 0.3
        r = np.hypot(d - 0.016, (t % 0.035) - 0.0175)[rivet]
        self.height[sel[rivet]] += 0.0015 * np.sqrt(np.clip(1 - (r / 0.0035) ** 2, 0, 1))
        self.leather_edges(sel, [p.lower], stitch_inset=0.026)

    def piece_pauldron_1(self, sel, p):
        leather = sel[self.td['surf'][sel] == SURF['leather_dark']]
        self.albedo[leather] *= hex_rgb(PAULDRON_LEATHER) / self.albedo[leather].mean(0)
        self.lames_detail(sel, p)

    piece_pauldron_2 = piece_pauldron_1

    def piece_crown_plate(self, sel, p):
        P = self.td['P'][sel]
        rel = P - p.center
        r = np.linalg.norm(rel, axis=1)
        engr = np.abs(np.sin(r * 600)) < 0.15
        self.height[sel[engr]] -= 0.0003
        self.albedo[sel[engr]] *= 0.7

    def cloth_wear(self):
        P = self.td['P']
        S = self.td['surf']
        cloth = np.isin(S, [SURF[k] for k in ('robe_celadon', 'coat_teal', 'coat_band', 'inner_white', 'trousers', 'wrap_cloth', 'robe_band')])
        n = fbm(P[cloth], 6.0, 3, 21)
        low = smoothstep(0.35, 0.05, P[cloth, 2])
        self.albedo[cloth] *= (1 - 0.08 * (n[:, None] - 0.5) - 0.12 * (low * n)[:, None])

    def maps(self, size):
        td = self.td
        H = np.zeros((size, size), np.float32)
        M = np.zeros((size, size), bool)
        MPT = np.ones((size, size), np.float32)
        H[td['y'], td['x']] = self.height
        M[td['y'], td['x']] = True
        MPT[td['y'], td['x']] = td['mpt']
        gx = np.zeros_like(H)
        gy = np.zeros_like(H)
        both_x = M & np.roll(M, -1, 1) & np.roll(M, 1, 1)
        both_y = M & np.roll(M, -1, 0) & np.roll(M, 1, 0)
        gx[both_x] = ((np.roll(H, -1, 1) - np.roll(H, 1, 1)) / (2 * MPT))[both_x]
        gy[both_y] = ((np.roll(H, -1, 0) - np.roll(H, 1, 0)) / (2 * MPT))[both_y]
        nh = normalize(np.stack([-gx, -gy, np.ones_like(H)], -1))
        nf = np.zeros((size, size, 3), np.float32)
        nf[..., 2] = 1
        nf[td['y'], td['x']] = self.fabric_n
        n = normalize(np.concatenate([nh[..., :2] + nf[..., :2], (nh[..., 2] * nf[..., 2])[..., None]], -1))
        albedo = np.zeros((size, size, 3), np.float32)
        albedo[td['y'], td['x']] = self.albedo
        orm = np.zeros((size, size, 3), np.float32)
        orm[td['y'], td['x']] = np.stack([self.ao, self.rough, self.metal], -1)
        return albedo, n, orm, M
