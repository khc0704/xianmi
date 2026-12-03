import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const serverDir = join(root, 'apps/server');
const serverRequire = createRequire(join(serverDir, 'package.json'));
export const WebSocket = serverRequire('ws');
const { tsImport } = await import(pathToFileURL(serverRequire.resolve('tsx/esm/api')).href);
export const protocol = await tsImport(pathToFileURL(join(root, 'packages/shared/src/protocol/index.ts')).href, import.meta.url);

const BUTTON = { attack: 1, skill1: 2, skill2: 4, dodge: 8 };
const AGGRO_M = 60;
const MELEE_M = 1.8;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv = process.argv.slice(2)) {
  return Object.fromEntries(
    argv.map((a) => {
      const [k, ...v] = a.replace(/^--/, '').split('=');
      return [k, v.length ? v.join('=') : 'true'];
    }),
  );
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export async function waitForHttp(url, timeoutMs, child) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) break;
    try {
      if ((await fetch(url)).ok) return true;
    } catch {}
    await sleep(100);
  }
  return false;
}

export async function startGameServer(env = {}, { stdio = 'inherit' } = {}) {
  const port = await freePort();
  const child = spawn(join(serverDir, 'node_modules/.bin/tsx'), ['src/main.ts'], {
    cwd: serverDir,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'warn', STATS_INTERVAL_MS: '0', ...env },
    stdio: ['ignore', stdio, stdio],
  });
  const base = `http://127.0.0.1:${port}`;
  if (await waitForHttp(`${base}/healthz`, 15_000, child)) return { child, port, url: `ws://127.0.0.1:${port}/ws`, base };
  child.kill();
  throw new Error('game server did not start');
}

function frameBytes(payload) {
  return payload + (payload < 126 ? 2 : payload < 65536 ? 4 : 10);
}

export class Bot {
  constructor(i, url, codec = protocol.binaryCodec) {
    this.i = i;
    this.name = `bot${i}`;
    this.codec = codec;
    this.seq = 0;
    this.online = false;
    this.closed = false;
    this.handle = 0;
    this.x = 0;
    this.z = 0;
    this.snapTick = 0;
    this.ents = new Map();
    this.mx = 0;
    this.mz = 0;
    this.nextTurn = 0;
    this.nextPress = { attack: 0, skill1: 0, skill2: 0, dodge: 0 };
    this.pingId = 0;
    this.pendingPing = new Map();
    this.resetCounters();
    this.ws = new WebSocket(url);
    this.ws.on('open', () => this.send({ t: 'hello', v: protocol.PROTOCOL_VERSION, name: this.name }));
    this.ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
    this.ws.on('close', (code) => {
      this.closed = true;
      this.online = false;
      this.closeCode = code;
    });
    this.ws.on('error', () => {});
  }

  send(msg) {
    this.ws.send(this.codec.encode(msg));
  }

  onMessage(data, isBinary) {
    this.msgsIn++;
    this.bytesIn += frameBytes(data.length);
    const m = this.codec.decode(isBinary ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data.toString());
    if (!m) {
      this.undecodable++;
      return;
    }
    switch (m.t) {
      case 'welcome':
        this.online = true;
        this.id = m.id;
        this.handle = m.h;
        this.x = m.state.x;
        this.z = m.state.z;
        return;
      case 'snap':
        this.onSnap(m);
        return;
      case 'pong': {
        const sent = this.pendingPing.get(m.id);
        if (sent !== undefined) {
          this.rtts.push(performance.now() - sent);
          this.pendingPing.delete(m.id);
        }
      }
    }
  }

  onSnap(m) {
    this.snaps++;
    this.snapTick = m.tick;
    this.x = m.you.state.x;
    this.z = m.you.state.z;
    this.dead = m.you.combat.action === 'dead';
    for (const h of m.lv ?? []) this.ents.delete(h);
    for (const e of m.en ?? []) {
      this.ents.set(e.view.h, { x: e.view.x, z: e.view.z, enemy: e.team === 'enemy', alive: e.combat.hp > 0 && e.combat.action !== 'dead' });
    }
    for (const v of m.ents) {
      const e = this.ents.get(v.h);
      if (e) {
        e.x = v.x;
        e.z = v.z;
      }
    }
    for (const c of m.cs) {
      const e = this.ents.get(c.h);
      if (e) e.alive = c.hp > 0 && c.action !== 'dead';
    }
    for (const ev of m.ev) {
      this.events++;
      if (ev.type === 'hit' && ev.attacker === this.handle) this.myHits++;
      if (ev.type === 'death') this.deathsSeen++;
    }
    if (this.snaps % 15 === 0) {
      this.entsSampled += m.ents.length;
      this.entsSamples++;
    }
  }

  nearestEnemy() {
    let best;
    let bestD = AGGRO_M;
    for (const e of this.ents.values()) {
      if (!e.enemy || !e.alive) continue;
      const d = Math.hypot(e.x - this.x, e.z - this.z);
      if (d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best ? { e: best, d: bestD } : undefined;
  }

  press(name, now, everyMs) {
    if (now < this.nextPress[name]) return 0;
    this.nextPress[name] = now + everyMs * (0.8 + Math.random() * 0.4);
    return BUTTON[name];
  }

  tick(now) {
    if (!this.online) return;
    const target = this.dead ? undefined : this.nearestEnemy();
    let mx = this.mx;
    let mz = this.mz;
    let ax = 0;
    let az = 0;
    let b = 0;
    if (target) {
      const dx = (target.e.x - this.x) / (target.d || 1);
      const dz = (target.e.z - this.z) / (target.d || 1);
      ax = Math.round(dx * 127);
      az = Math.round(dz * 127);
      if (target.d > MELEE_M) {
        mx = ax;
        mz = az;
        if (target.d < 6) b |= this.press('skill1', now, 6000);
      } else {
        mx = 0;
        mz = 0;
        b |= this.press('attack', now, 200) | this.press('skill2', now, 11000);
        if (Math.random() < 1 / 150) b |= this.press('dodge', now, 1500);
      }
      this.actingTicks++;
    } else if (now >= this.nextTurn) {
      const stop = Math.random() < 0.15;
      const a = Math.random() * Math.PI * 2;
      this.mx = stop ? 0 : Math.round(Math.cos(a) * 127);
      this.mz = stop ? 0 : Math.round(Math.sin(a) * 127);
      mx = this.mx;
      mz = this.mz;
      this.nextTurn = now + 1000 + Math.random() * 2000;
    }
    if (b) this.presses++;
    const msg = { t: 'input', seq: this.seq++, mx, mz, fl: false };
    if (ax !== 0 || az !== 0) {
      msg.ax = ax;
      msg.az = az;
    }
    if (b) msg.b = b;
    if (this.snapTick > 0) msg.vt = Math.max(0, this.snapTick - 3);
    this.send(msg);
  }

  ping(now) {
    if (!this.online) return;
    const id = this.pingId++;
    this.pendingPing.set(id, now);
    this.send({ t: 'ping', id, ct: now });
  }

  resetCounters() {
    this.bytesIn = 0;
    this.msgsIn = 0;
    this.snaps = 0;
    this.entsSampled = 0;
    this.entsSamples = 0;
    this.rtts = [];
    this.events = 0;
    this.myHits = 0;
    this.deathsSeen = 0;
    this.presses = 0;
    this.actingTicks = 0;
    this.undecodable = 0;
  }
}

export function driveBots(bots, tickMs = 1000 / 30) {
  const start = performance.now();
  let sent = 0;
  return setInterval(() => {
    const now = performance.now();
    const due = Math.floor((now - start) / tickMs);
    const n = Math.min(due - sent, 3);
    for (let k = 0; k < n; k++) for (const b of bots) b.tick(now);
    sent = due;
  }, tickMs / 2);
}
