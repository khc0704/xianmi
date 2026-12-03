// Usage: node scripts/build-hud-font.mjs [--check]
// Builds the HUD subset of LXGW WenKai TC 700 from apps/client/src/ui/strings.ts (see docs/tech/ui.md).
// --check only reports characters in strings.ts that the committed subset does not cover.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'apps/client');
const STRINGS_FILE = join(CLIENT, 'src/ui/strings.ts');
const FONTSOURCE = join(CLIENT, 'node_modules/@fontsource/lxgw-wenkai-tc');
const OUT_DIR = join(CLIENT, 'src/ui/fonts');
const FONT_FILE = 'xianmi-hud-kai-700.woff2';
const CSS_FILE = 'hud-kai.css';
const FAMILY = 'Xianmi HUD Kai';
const POSTSCRIPT = 'XianmiHUDKai-Bold';
const PY_DEPS = ['fonttools==4.69.1', 'brotli==1.2.1'];
const VENV = join(tmpdir(), 'xianmi-fonttools-4.69.1');
const ALWAYS = '0123456789 !"#%&\'()*+,-./:;<=>?[]_~，。、：；！？「」『』（）《》〈〉…—·～';

const neededCodepoints = () => {
  const source = readFileSync(STRINGS_FILE, 'utf8');
  const start = source.indexOf('export const STRINGS');
  const end = source.indexOf('} as const', start);
  if (start < 0 || end < 0) throw new Error('STRINGS table not found in strings.ts');
  const literals = source.slice(start, end).matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g);
  const chars = new Set(ALWAYS);
  for (const [, single, double] of literals) for (const ch of single ?? double) chars.add(ch);
  return [...chars].map((ch) => ch.codePointAt(0)).sort((a, b) => a - b);
};

const parseRanges = (text) =>
  [...text.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/gi)].map(([, a, b]) => [
    parseInt(a, 16),
    parseInt(b ?? a, 16),
  ]);

const toRanges = (codepoints) => {
  const ranges = [];
  for (const cp of codepoints) {
    const last = ranges.at(-1);
    if (last && cp === last[1] + 1) last[1] = cp;
    else ranges.push([cp, cp]);
  }
  return ranges
    .map(([a, b]) => (a === b ? `U+${a.toString(16)}` : `U+${a.toString(16)}-${b.toString(16)}`))
    .join(', ');
};

const fontsourceFaces = () =>
  readFileSync(join(FONTSOURCE, '700.css'), 'utf8')
    .split('@font-face')
    .slice(1)
    .map((block) => ({
      file: join(FONTSOURCE, block.match(/url\(\.\/(files\/[^)]+\.woff2)\)/)[1]),
      ranges: parseRanges(block.match(/unicode-range:([^;]+);/)?.[1] ?? ''),
    }));

const check = () => {
  const cssPath = join(OUT_DIR, CSS_FILE);
  const covered = existsSync(cssPath)
    ? parseRanges(readFileSync(cssPath, 'utf8').match(/unicode-range:([^;]+);/)?.[1] ?? '')
    : [];
  const missing = neededCodepoints().filter((cp) => !covered.some(([a, b]) => cp >= a && cp <= b));
  if (missing.length === 0) {
    console.log('HUD font subset covers every character in strings.ts.');
    return;
  }
  console.error(`Missing from the HUD subset: ${String.fromCodePoint(...missing)}`);
  console.error('Run: node scripts/build-hud-font.mjs');
  process.exit(1);
};

const python = () => {
  const bin = join(VENV, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!existsSync(bin)) {
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', VENV], {
      stdio: 'inherit',
    });
    execFileSync(bin, ['-m', 'pip', 'install', '--quiet', ...PY_DEPS], { stdio: 'inherit' });
  }
  return bin;
};

const SUBSET_PY = `
import json, sys
from fontTools.ttLib import TTFont
from fontTools.subset import Options, Subsetter
from fontTools.merge import Merger

spec = json.load(sys.stdin)
parts = []
for i, part in enumerate(spec["parts"]):
    font = TTFont(part["file"])
    options = Options()
    options.drop_tables += ["BASE"]
    options.layout_features = ["vert", "vrt2"]
    subsetter = Subsetter(options)
    subsetter.populate(unicodes=part["codepoints"])
    subsetter.subset(font)
    font.flavor = None
    path = f'{spec["tmp"]}/part{i}.ttf'
    font.save(path)
    parts.append(path)

font = Merger().merge(parts) if len(parts) > 1 else TTFont(parts[0])
font.recalcTimestamp = False
source_head = TTFont(spec["parts"][0]["file"])["head"]
font["head"].created = source_head.created
font["head"].modified = source_head.modified
name = font["name"]
for name_id in (1, 3, 4, 6, 16, 17):
    name.removeNames(nameID=name_id)
name.setName(spec["family"], 1, 3, 1, 0x409)
name.setName(spec["postscript"], 3, 3, 1, 0x409)
name.setName(spec["family"] + " Bold", 4, 3, 1, 0x409)
name.setName(spec["postscript"], 6, 3, 1, 0x409)
name.setName("This font is a subset of LXGW WenKai TC Bold, modified for the Xianmi HUD.", 10, 3, 1, 0x409)
font.flavor = "woff2"
font.save(spec["out"])
print(len(font.getGlyphOrder()))
`;

const build = () => {
  const codepoints = neededCodepoints();
  const faces = fontsourceFaces();
  const byFile = new Map();
  const unknown = [];
  for (const cp of codepoints) {
    const face = faces.find((f) => f.ranges.some(([a, b]) => cp >= a && cp <= b));
    if (!face) {
      unknown.push(cp);
      continue;
    }
    byFile.set(face.file, [...(byFile.get(face.file) ?? []), cp]);
  }
  if (unknown.length)
    console.warn(`Not in LXGW WenKai TC, skipped: ${String.fromCodePoint(...unknown)}`);

  mkdirSync(OUT_DIR, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'xianmi-hud-font-'));
  const out = join(OUT_DIR, FONT_FILE);
  try {
    const spec = {
      tmp,
      out,
      family: FAMILY,
      postscript: POSTSCRIPT,
      parts: [...byFile].map(([file, cps]) => ({ file, codepoints: cps })),
    };
    const glyphs = execFileSync(python(), ['-I', '-c', SUBSET_PY], {
      input: JSON.stringify(spec),
      encoding: 'utf8',
      env: { ...process.env, PYTHONHASHSEED: '0' },
    }).trim();
    const covered = codepoints.filter((cp) => !unknown.includes(cp));
    writeFileSync(
      join(OUT_DIR, CSS_FILE),
      `/* Generated by scripts/build-hud-font.mjs from ui/strings.ts. Do not edit. */\n` +
        `@font-face {\n` +
        `  font-family: '${FAMILY}';\n` +
        `  font-style: normal;\n` +
        `  font-weight: 700;\n` +
        `  font-display: block;\n` +
        `  src: url('./${FONT_FILE}') format('woff2');\n` +
        `  unicode-range: ${toRanges(covered)};\n` +
        `}\n`,
    );
    const prettier = join(ROOT, 'node_modules/.bin/prettier');
    if (existsSync(prettier)) execFileSync(prettier, ['--write', join(OUT_DIR, CSS_FILE)]);
    copyFileSync(join(FONTSOURCE, 'LICENSE'), join(OUT_DIR, 'OFL.txt'));
    const bytes = readFileSync(out).length;
    console.log(
      `${FONT_FILE}: ${covered.length} characters, ${glyphs} glyphs, ${bytes} bytes from ${byFile.size} fontsource chunks`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
};

if (process.argv.includes('--check')) check();
else build();
