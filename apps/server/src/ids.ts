// Globally-unique ids (D-006): never per-server or per-room counters, so data from different 區服
// can be merged without renumbering. Format: `<prefix>_<ULID>` — 26 Crockford base32 chars,
// 48-bit millisecond timestamp + 80 random bits, lexicographically sortable by creation time.
import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type IdPrefix = 'pl' | 'cn' | 'zn';

export function newId(prefix: IdPrefix, nowMs = Date.now()): string {
  return `${prefix}_${ulid(nowMs)}`;
}

export function ulid(nowMs = Date.now()): string {
  let out = '';
  let t = Math.floor(nowMs);
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[t % 32] + out;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(10);
  // 80 bits -> 16 base32 chars, 5 bits at a time.
  let acc = 0;
  let bits = 0;
  for (const byte of rnd) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

/** Unguessable bearer secret (e.g. resume tokens): 128 bits as 32 lowercase hex chars. */
export function newSecret(): string {
  return randomBytes(16).toString('hex');
}
