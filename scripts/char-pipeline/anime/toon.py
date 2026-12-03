import contextlib

import numpy as np

import shading
from fitting import smoothstep
from piece import SURF
from shading import Shader, cloud_band, hex_rgb

REALISTIC_GOLD = hex_rgb('#D4AE57')
GROUPS = {
    'toon_cloth': ('inner_white', 'robe_celadon', 'coat_teal', 'coat_band', 'robe_band', 'brocade', 'cord_red', 'trousers', 'wrap_cloth', 'tassel'),
    'toon_leather': ('leather_dark', 'leather_brown', 'boot'),
    'toon_metal': ('gold_trim', 'bronze', 'silver'),
    'toon_jade': ('jade',),
}
GROUP_OF = {SURF[s]: g for g, names in GROUPS.items() for s in names}


@contextlib.contextmanager
def flat_noise():
    saved = shading.fbm, shading.value_noise, shading.hash3
    shading.fbm = lambda P, *a, **k: np.full(len(P), 0.5)
    shading.value_noise = lambda P, *a, **k: np.full(len(P), 0.5)
    shading.hash3 = lambda P, seed=0: np.full(np.shape(P)[:-1], 0.5)
    try:
        yield
    finally:
        shading.fbm, shading.value_noise, shading.hash3 = saved


class ToonShader(Shader):
    def __init__(self, td, pieces, palette, lm):
        super().__init__(td, pieces, None, palette, lm)
        self.gold_c = self.color('gold_trim')
        self.ink = np.zeros(len(td['x']))

    def fabric(self, sel, surf, key, *args, **kwargs):
        self.albedo[sel] = self.color(surf)

    def metal_surface(self, sel, surf, noise_seed=1):
        N = self.td['N_final'][sel]
        c = self.color(surf)
        facing = N @ np.array([0.25, -0.45, 0.86])
        light = smoothstep(0.55, 0.62, facing)
        dark = smoothstep(-0.05, -0.12, facing)
        self.albedo[sel] = c * (1 + 0.28 * light - 0.3 * dark)[:, None]
        self.metal[sel] = 1.0

    def brocade(self, sel):
        if not len(sel):
            return
        x, y = self.xm[sel], self.ym[sel]
        period = 0.026
        row = np.floor(y / period)
        a = (x / period + 0.5 * (row % 2)) % 1.0 - 0.5
        b = (y / period) % 1.0 - 0.5
        diamond = np.abs(a) + np.abs(b) < 0.16
        self.albedo[sel] = np.where(diamond[:, None], self.gold_c * 0.85, self.color('brocade'))

    def jade(self, sel):
        if not len(sel):
            return
        N = self.td['N_final'][sel]
        glint = smoothstep(0.7, 0.76, N @ np.array([0.2, -0.5, 0.84]))
        self.albedo[sel] = self.color('jade') * (1 + 0.45 * glint)[:, None]

    def gold(self, s, lift=0.0005):
        self.albedo[s] = self.gold_c
        self.height[s] += lift

    def band_paint(self, sel, d, t, W, ground):
        inside = d < W
        s = sel[inside]
        gold, edge = cloud_band(d[inside], t[inside], W)
        self.albedo[s] = np.where(gold[:, None], self.gold_c, self.color(ground))
        self.ink[s[np.abs(d[inside] - W) < 0.0012]] = 1.0

    def cloth_wear(self):
        pass

    def run(self):
        with flat_noise():
            super().run()
        realistic = np.abs(self.albedo - REALISTIC_GOLD).max(1) < 1e-4
        self.albedo[realistic] = self.gold_c


def outline_mask(cover, piece, mirror, P, mpt, width):
    h, w = cover.shape
    dist = np.full((h, w), np.inf, np.float32)
    edge = np.zeros((h, w), bool)
    for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        nb_cover = np.roll(np.roll(cover, dy, 0), dx, 1)
        nb_piece = np.roll(np.roll(piece, dy, 0), dx, 1)
        edge |= cover & (~nb_cover | (nb_piece != piece))
    centre = mirror & (np.abs(P[..., 0]) < 4 * mpt)
    edge &= ~centre
    dist[edge] = 0.5
    front = edge.copy()
    for step in range(1, int(np.ceil(width)) + 2):
        grown = np.zeros_like(front)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            grown |= np.roll(np.roll(front, dy, 0), dx, 1)
        grown &= cover & ~np.isfinite(dist)
        dist[grown] = step + 0.5
        front = grown
    return smoothstep(width + 0.5, width - 0.7, dist)


def ink_colour(albedo):
    lum = albedo @ np.array([0.2126, 0.7152, 0.0722])
    tint = np.array([0.32, 0.3, 0.42])
    return albedo * tint * (0.6 + 0.4 * np.clip(lum, 0, 1))[..., None] + np.array([0.012, 0.01, 0.018])
