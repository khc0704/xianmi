// Usage: node scripts/audio-check.mjs [baseUrl=http://localhost:5205] [--json=out.json]
// Renders every synthesized sound and stress scenario through OfflineAudioContext in headless
// Chromium (via the dev-only lab page) and asserts level, length and spectral character.
// Needs the client dev server running. Metrics are explained in docs/tech/audio.md.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');

const args = process.argv.slice(2);
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5205').replace(/\/$/, '');
const jsonOut = args.find((a) => a.startsWith('--json='))?.slice(7);

const DURATION = {
  'swish.light': [0.15, 0.3],
  'swish.heavy': [0.22, 0.45],
  'layer.thump.light': [0.08, 0.2],
  'layer.thump.heavy': [0.15, 0.4],
  'impact.light': [0.1, 0.3],
  'impact.light.crit': [0.1, 0.3],
  'impact.medium.thunder': [0.15, 0.45],
  'impact.heavy': [0.3, 0.7],
  'impact.heavy.thunder': [0.3, 0.7],
  'impact.burst': [0.45, 1.0],
  'impact.hurt': [0.1, 0.3],
  'impact.earth': [0.3, 0.7],
  'thunder.big': [1.3, 2.8],
  'thunder.burst': [0.7, 1.6],
  charge: [0.25, 0.45],
  dash: [0.3, 0.55],
  dodge: [0.15, 0.35],
  evade: [0.6, 1.3],
  stun: [0.6, 1.0],
  'drum.small': [0.2, 0.45],
  'drum.big': [0.5, 0.95],
  stone: [0.35, 0.8],
  'death.small': [0.6, 1.4],
  'death.big': [0.9, 1.8],
  'mark.1': [0.04, 0.15],
  'mark.2': [0.04, 0.15],
};
const CHIME_SCALE = [1046.5, 1174.66, 1396.91, 1567.98, 1760.0];
const onScale = (hz, octave = 1) => CHIME_SCALE.some((f) => Math.abs(hz / (f * octave) - 1) < 0.03);

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(`${base}/lab/audio.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__audioLab, null, { timeout: 30000 });

const data = await page.evaluate(async () => {
  const lab = window.__audioLab;

  function biquad(x, sr, type, f0, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * f0) / sr;
    const alpha = Math.sin(w) / (2 * q);
    const cos = Math.cos(w);
    const lp = type === 'lowpass';
    const b0 = lp ? (1 - cos) / 2 : (1 + cos) / 2;
    const b1 = lp ? 1 - cos : -(1 + cos);
    const a0 = 1 + alpha;
    const [nb0, nb1, nb2, na1, na2] = [b0, b1, b0, -2 * cos, 1 - alpha].map((v) => v / a0);
    const y = new Float32Array(x.length);
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = nb0 * x[i] + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
      x2 = x1;
      x1 = x[i];
      y2 = y1;
      y1 = v;
      y[i] = v;
    }
    return y;
  }
  const band = (x, sr, type, f) => biquad(biquad(x, sr, type, f), sr, type, f);
  const energy = (x, a, b) => {
    let e = 0;
    for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) e += x[i] * x[i];
    return e;
  };
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const wr = Math.cos(ang * k),
            wi = Math.sin(ang * k);
          const ur = re[i + k],
            ui = im[i + k];
          const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
          const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
          re[i + k] = ur + vr;
          im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr;
          im[i + k + len / 2] = ui - vi;
        }
      }
    }
  }
  function peakFreq(x, start, sr, size = 8192) {
    const re = new Float64Array(size),
      im = new Float64Array(size);
    for (let i = 0; i < size; i++)
      re[i] = (x[start + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
    fft(re, im);
    let best = 0,
      bin = 0;
    for (let k = 1; k < size / 2; k++) {
      const m = re[k] * re[k] + im[k] * im[k];
      if (m > best) {
        best = m;
        bin = k;
      }
    }
    return (bin * sr) / size;
  }
  function metrics(buf) {
    const sr = buf.sampleRate;
    const L = buf.getChannelData(0),
      R = buf.getChannelData(1);
    const n = L.length;
    const mono = new Float32Array(n);
    let peak = 0,
      hot = 0,
      over = 0,
      sum = 0;
    for (let i = 0; i < n; i++) {
      mono[i] = 0.5 * (L[i] + R[i]);
      const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      peak = Math.max(peak, a);
      if (a >= 0.95) hot++;
      if (a >= 0.999) over++;
      sum += L[i] * L[i] + R[i] * R[i];
    }
    let onset = 0,
      end = 0;
    const on = peak * 0.01,
      off = peak * 10 ** (-50 / 20);
    for (let i = 0; i < n; i++)
      if (Math.max(Math.abs(L[i]), Math.abs(R[i])) > on) {
        onset = i;
        break;
      }
    for (let i = n - 1; i >= 0; i--)
      if (Math.max(Math.abs(L[i]), Math.abs(R[i])) > off) {
        end = i;
        break;
      }
    const w50 = [onset, onset + Math.round(0.05 * sr)];
    const all = [onset, end + 1];
    const mid = Math.round((onset + end) / 2);
    const hp2k = band(mono, sr, 'highpass', 2000);
    const lp200 = band(mono, sr, 'lowpass', 200);
    const lp100 = band(mono, sr, 'lowpass', 100);
    const total = energy(mono, ...all) || 1e-12;
    const total50 = energy(mono, ...w50) || 1e-12;
    return {
      peak,
      rmsDb: 10 * Math.log10(sum / (2 * n) + 1e-20),
      onset: onset / sr,
      duration: (end - onset) / sr,
      hf2k50: energy(hp2k, ...w50) / total50,
      hf2k: energy(hp2k, ...all) / total,
      lf200: energy(lp200, ...all) / total,
      sub100: energy(lp100, ...all),
      firstHalf: energy(mono, onset, mid) / total,
      peakFreq: peakFreq(mono, onset + Math.round(0.005 * sr), sr),
      peakFreq250: peakFreq(mono, onset + Math.round(0.25 * sr), sr),
      hot,
      over,
      samples: n,
      tailAfter08: energy(mono, Math.round(0.8 * sr), n) / (energy(mono, 0, n) || 1e-12),
    };
  }

  const sounds = {};
  for (const name of lab.sounds) {
    sounds[name] = {
      dry: metrics(await lab.renderSound(name, 7, true)),
      mixed: metrics(await lab.renderSound(name, 7, false)),
    };
  }
  const scenarios = {};
  for (const name of lab.scenarios) {
    const out = {};
    for (const mode of ['raw', 'dry', 'mixed']) {
      const t0 = performance.now();
      const { buffer, stats } = await lab.renderScenario(name, 11, mode);
      const renderMs = performance.now() - t0;
      out[mode] = { ...metrics(buffer), stats, realtime: (buffer.duration * 1000) / renderMs };
    }
    scenarios[name] = out;
  }
  const ambience = metrics(await lab.renderAmbience(24, 5));
  return { sounds, scenarios, ambience };
});

let failures = 0;
const check = (ok, msg) => {
  if (!ok) {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
  return ok;
};
const report = (ok, msg) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
};
const f = (v, d = 3) => v.toFixed(d);

console.log(
  '\nsound                    dryPeak  mixPeak  dur(s)   hf>2k@50ms  lf<200  peakHz  @250ms',
);
for (const [name, { dry, mixed }] of Object.entries(data.sounds)) {
  console.log(
    `${name.padEnd(24)} ${f(dry.peak)}    ${f(mixed.peak)}    ${f(dry.duration)}    ${f(dry.hf2k50)}       ${f(dry.lf200)}   ${String(Math.round(dry.peakFreq)).padStart(5)}  ${String(Math.round(dry.peakFreq250)).padStart(5)}`,
  );
  const [lo, hi] = DURATION[name] ?? [0, Infinity];
  check(dry.peak > 0.05, `${name}: silent (peak ${f(dry.peak)})`);
  check(mixed.peak < 1, `${name}: mixed peak ${f(mixed.peak)} >= 1`);
  check(mixed.over === 0, `${name}: ${mixed.over} samples at full scale`);
  check(
    dry.duration >= lo && dry.duration <= hi,
    `${name}: duration ${f(dry.duration)} outside [${lo}, ${hi}]`,
  );
}

const S = Object.fromEntries(Object.entries(data.sounds).map(([k, v]) => [k, v.dry]));
const spectral = [
  [
    'thunder crack is brighter than the thump in its first 50 ms',
    S['thunder.big'].hf2k50 > 4 * S['layer.thump.light'].hf2k50 && S['thunder.big'].hf2k50 > 0.25,
  ],
  ['thunder burst crack is bright in its first 50 ms', S['thunder.burst'].hf2k50 > 0.25],
  ['thump energy is mostly below 200 Hz (light)', S['layer.thump.light'].lf200 > 0.7],
  ['thump energy is mostly below 200 Hz (heavy)', S['layer.thump.heavy'].lf200 > 0.8],
  [
    'heavy impact has >2x the sub (<100 Hz) of a light impact',
    S['impact.heavy'].sub100 > 2 * S['impact.light'].sub100,
  ],
  ['burst impact has more sub than heavy', S['impact.burst'].sub100 > S['impact.heavy'].sub100],
  [
    'thunder impact is brighter than a plain heavy impact',
    S['impact.heavy.thunder'].hf2k > S['impact.heavy'].hf2k,
  ],
  ['impact has a bright transient (>2 kHz in first 50 ms)', S['impact.light'].hf2k50 > 0.1],
  [
    'swish is airy: little energy below 200 Hz',
    S['swish.light'].lf200 < 0.1 && S['swish.light'].hf2k > 0.2,
  ],
  [
    'heavy swish carries more low end than the light one',
    S['swish.heavy'].lf200 > S['swish.light'].lf200,
  ],
  ['dash is bright (electric)', S.dash.hf2k > 0.2],
  ['dodge is softer/darker than the sword swish', S.dodge.hf2k < S['swish.light'].hf2k],
  ['evade ting fundamental near 1568 Hz (G6)', Math.abs(S.evade.peakFreq - 1568) < 40],
  ['war drum (big) energy mostly below 200 Hz', S['drum.big'].lf200 > 0.6],
  ['big drum is lower than small drum', S['drum.big'].lf200 > S['drum.small'].lf200],
  ['stone crack: bright onset plus low mass', S.stone.hf2k50 > 0.15 && S.stone.lf200 > 0.15],
  [
    'death opens with a dark exhale (little >2 kHz in first 50 ms)',
    S['death.small'].hf2k50 < 0.15 && S['death.big'].hf2k50 < 0.15,
  ],
  ['death resolves into a chime on the pentatonic scale', onScale(S['death.small'].peakFreq250)],
  [
    'elite death chime is an octave lower, still on the scale',
    onScale(S['death.big'].peakFreq250, 0.5),
  ],
  ['stun buzz is mid/high (not a thump)', S.stun.lf200 < 0.2],
  ['charge rises (more energy in the second half)', S.charge.firstHalf < 0.4],
  ['mark chirp is bright', S['mark.1'].hf2k > 0.5],
];
console.log('\nspectral character');
for (const [msg, ok] of spectral) report(ok, msg);

console.log(
  '\nscenario                  rawPeak  managedPeak  mixPeak  >=0.95  voices(started/peak)  merged dropped stolen cancelled',
);
for (const [name, { raw, dry, mixed }] of Object.entries(data.scenarios)) {
  const st = mixed.stats;
  console.log(
    `${name.padEnd(25)} ${f(raw.peak).padStart(7)}  ${f(dry.peak).padStart(11)}  ${f(mixed.peak).padStart(7)}  ${String(mixed.hot).padStart(6)}  ${`${st.started}/${st.peakVoices}`.padStart(20)}  ${String(st.merged).padStart(6)} ${String(st.dropped).padStart(7)} ${String(st.stolen).padStart(6)} ${String(st.cancelled).padStart(9)} ${String(st.ducked).padStart(6)}`,
  );
  check(mixed.peak < 1, `${name}: mixed peak ${f(mixed.peak)} >= 1`);
  check(mixed.over === 0, `${name}: ${mixed.over} samples at full scale`);
  check(mixed.hot / mixed.samples < 0.001, `${name}: ${mixed.hot} samples above 0.95`);
  check(st.peakVoices <= 24, `${name}: ${st.peakVoices} voices > limit`);
}
const sc = data.scenarios;
check(
  sc['30 hits same tick'].mixed.stats.started <= 8,
  '30 hits: more than 8 impact voices started',
);
check(
  sc['30 hits same tick'].dry.peak < sc['30 hits same tick'].raw.peak / 2,
  '30 hits: merging did not reduce the raw sum by half',
);
check(
  sc['Heaven call interrupted'].dry.tailAfter08 < 0.01,
  `interrupted heaven call still rumbles (tail ${f(sc['Heaven call interrupted'].dry.tailAfter08, 4)})`,
);
check(
  sc['Heaven call interrupted'].mixed.stats.cancelled >= 1,
  'interrupted heaven call: nothing cancelled',
);

const sw = sc['Swarm 3 s sustained'].mixed;
console.log(
  `\nsustained swarm offline render: ${f(sw.realtime, 1)}x realtime (${sw.stats.started} voices in ${f(sw.samples / 48000, 1)} s)`,
);

const a = data.ambience;
console.log(
  `\nambience 24 s: peak ${f(a.peak)}  rms ${f(a.rmsDb, 1)} dBFS  lf<200 ${f(a.lf200)}  >2k ${f(a.hf2k)}`,
);
check(a.hf2k > 0.01, `ambience has no bird energy above 2 kHz (${f(a.hf2k)})`);
check(a.peak > 0.01 && a.peak < 0.5, `ambience peak ${f(a.peak)} not in (0.01, 0.5)`);
check(a.rmsDb > -50 && a.rmsDb < -24, `ambience rms ${f(a.rmsDb, 1)} dBFS not in (-50, -24)`);

await page.click('text=Sword 1');
await page.click('text=Hit heavy');
await page.click('text=Heaven call on swarm');
await page.waitForTimeout(800);
const live = await page.evaluate(() => {
  const s = document.querySelector('#stats')?.textContent ?? '';
  return s;
});
console.log(`\nlive createSfx smoke: ${live}`);
check(
  /context running/.test(live) && !/started 0 /.test(live),
  'live createSfx did not start voices',
);
check(pageErrors.length === 0, `page errors: ${pageErrors.join(' | ')}`);

if (jsonOut) writeFileSync(jsonOut, JSON.stringify(data, null, 2));
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall audio checks passed');
process.exit(failures ? 1 : 0);
