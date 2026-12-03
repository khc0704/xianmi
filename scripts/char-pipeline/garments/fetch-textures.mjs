// Usage: node scripts/char-pipeline/garments/fetch-textures.mjs <cache-dir>
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SOURCES = {
  rough_linen: ['diff', 'nor_gl', 'arm'],
  crepe_satin: ['diff', 'nor_gl', 'arm'],
  floral_jacquard: ['diff', 'nor_gl', 'arm'],
  brown_leather: ['diff', 'nor_gl', 'arm'],
  fabric_leather_02: ['diff', 'nor_gl', 'arm'],
  hessian_380: ['diff', 'nor_gl', 'arm'],
};
const MAPS = { diff: 'Diffuse', nor_gl: 'nor_gl', arm: 'arm' };
const HEADERS = { 'User-Agent': 'xianmi-asset-fetch/1.0' };

const cache = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('usage: node fetch-textures.mjs <cache-dir>');
  process.exit(1);
}
mkdirSync(cache, { recursive: true });

const json = async (url) => {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
};

const manifestPath = join(cache, 'manifest.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
for (const [id, maps] of Object.entries(SOURCES)) {
  const info = await json(`https://api.polyhaven.com/info/${id}`);
  const files = await json(`https://api.polyhaven.com/files/${id}`);
  const entry = { name: info.name, authors: Object.keys(info.authors), size_mm: info.dimensions, url: `https://polyhaven.com/a/${id}`, files: {} };
  mkdirSync(join(cache, id), { recursive: true });
  for (const map of maps) {
    const file = files[MAPS[map]]['1k'].jpg;
    const out = join(cache, id, `${map}.jpg`);
    if (!existsSync(out)) {
      const res = await fetch(file.url, { headers: HEADERS });
      if (!res.ok) throw new Error(`${file.url}: ${res.status}`);
      writeFileSync(out, Buffer.from(await res.arrayBuffer()));
    }
    const sha = createHash('sha256').update(readFileSync(out)).digest('hex');
    if (file.md5 && createHash('md5').update(readFileSync(out)).digest('hex') !== file.md5) throw new Error(`${out}: md5 mismatch`);
    entry.files[map] = { url: file.url, sha256: sha };
  }
  manifest[id] = entry;
  console.log(`${id}: ${entry.name} by ${entry.authors.join(', ')}`);
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
