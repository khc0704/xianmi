// Wire codecs. Owner: backend engineer.
//
// Game code only ever sees the semantic messages in messages.ts; a codec turns them into frames and
// back. Swapping JSON for a binary codec later means adding another `Codec` and choosing it at
// connection time; nothing that produces or consumes messages changes.
//
// `decode` is *structural only*: it returns `unknown`, and the caller must run `validateC2S` /
// `validateS2C` on the result before using it.
import type { MovementState } from '../movement';
import {
  MOVEMENT_MODES,
  MOVEMENT_STATE_FIELDS,
  type C2SMessage,
  type EntityView,
  type S2CMessage,
} from './messages';

/** A WebSocket frame payload: text for text codecs, bytes for binary codecs. */
export type WireData = string | Uint8Array;

export interface Codec {
  readonly name: string;
  /** Which WebSocket frame type this codec produces and accepts. */
  readonly frame: 'text' | 'binary';
  encode(msg: C2SMessage | S2CMessage): WireData;
  /** Parse a frame. Returns `undefined` when it is not a well-formed frame of this codec. */
  decode(data: WireData): unknown;
}

// ---------------------------------------------------------------------------------------------
// JSON codec
// ---------------------------------------------------------------------------------------------
//
// Plain JSON, except the hot paths are packed into positional tuples to save bytes:
//   snap.you            -> [x, z, altitude, facing, modeIndex, vx, vz, vy, modeTime]  (MOVEMENT_STATE_FIELDS order)
//   snap.ents[i]        -> [h, x, z, altitude, facing, modeIndex, vx, vz]
//   enter.ents[i].view  -> same tuple as snap.ents[i]
// Numbers are emitted with JSON's shortest round-trip form, so `you` stays bit-exact.

const VIEW_TUPLE_LENGTH = 8;

function modeIndex(mode: string): number {
  return (MOVEMENT_MODES as readonly string[]).indexOf(mode);
}

/** Unknown / malformed index -> an invalid marker the validator rejects. */
function modeFromIndex(i: unknown): unknown {
  return typeof i === 'number' && Number.isInteger(i) ? (MOVEMENT_MODES[i] ?? i) : i;
}

function packView(v: EntityView): number[] {
  return [v.h, v.x, v.z, v.altitude, v.facing, modeIndex(v.mode), v.vx, v.vz];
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
        return JSON.stringify({
          t: 'snap',
          tick: msg.tick,
          ack: msg.ack,
          you: packState(msg.you),
          ents: msg.ents.map(packView),
        });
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
