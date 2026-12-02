import type { MovementState } from '../movement';
import {
  MOVEMENT_MODES,
  MOVEMENT_STATE_FIELDS,
  type C2SMessage,
  type EntityView,
  type S2CMessage,
} from './messages';

export type WireData = string | Uint8Array;

export interface Codec {
  readonly name: string;
  readonly frame: 'text' | 'binary';
  encode(msg: C2SMessage | S2CMessage): WireData;
  decode(data: WireData): unknown;
}

const VIEW_TUPLE_LENGTH = 8;

function modeIndex(mode: string): number {
  return (MOVEMENT_MODES as readonly string[]).indexOf(mode);
}

function modeFromIndex(i: unknown): unknown {
  return typeof i === 'number' && Number.isInteger(i) ? (MOVEMENT_MODES[i] ?? i) : i;
}

function packView(v: EntityView): number[] {
  return [v.h, v.x, v.z, v.altitude, v.facing, modeIndex(v.mode), v.vx, v.vz];
}

const viewJsonCache = new WeakMap<EntityView, string>();

function viewJson(v: EntityView): string {
  let json = viewJsonCache.get(v);
  if (json === undefined) {
    json = JSON.stringify(packView(v));
    viewJsonCache.set(v, json);
  }
  return json;
}

function unpackView(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length !== VIEW_TUPLE_LENGTH) return raw;
  const [h, x, z, altitude, facing, m, vx, vz] = raw as unknown[];
  return { h, x, z, altitude, facing, mode: modeFromIndex(m), vx, vz };
}

function packState(s: MovementState): unknown[] {
  return MOVEMENT_STATE_FIELDS.map((k) => (k === 'mode' ? modeIndex(s.mode) : s[k]));
}

function unpackState(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length !== MOVEMENT_STATE_FIELDS.length) return raw;
  const out: Record<string, unknown> = {};
  MOVEMENT_STATE_FIELDS.forEach((k, i) => {
    out[k] = k === 'mode' ? modeFromIndex(raw[i]) : raw[i];
  });
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export const jsonCodec: Codec = {
  name: 'json',
  frame: 'text',

  encode(msg) {
    switch (msg.t) {
      case 'snap':
        return `{"t":"snap","tick":${JSON.stringify(msg.tick)},"ack":${JSON.stringify(msg.ack)},"you":${JSON.stringify(
          packState(msg.you),
        )},"ents":[${msg.ents.map(viewJson).join(',')}]}`;
      case 'enter':
        return JSON.stringify({
          t: 'enter',
          tick: msg.tick,
          ents: msg.ents.map((e) => ({ id: e.id, kind: e.kind, name: e.name, view: packView(e.view) })),
        });
      default:
        return JSON.stringify(msg);
    }
  },

  decode(data) {
    if (typeof data !== 'string') return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return undefined;
    }
    if (!isRecord(raw)) return raw;
    if (raw.t === 'snap') {
      raw.you = unpackState(raw.you);
      if (Array.isArray(raw.ents)) raw.ents = raw.ents.map(unpackView);
    } else if (raw.t === 'enter' && Array.isArray(raw.ents)) {
      raw.ents = raw.ents.map((e: unknown) => {
        if (isRecord(e)) e.view = unpackView(e.view);
        return e;
      });
    }
    return raw;
  },
};
