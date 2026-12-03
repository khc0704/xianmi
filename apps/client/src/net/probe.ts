import type { NetFrame } from './net-session';

export const NET_PROBE_GLOBAL = '__xianmiNetProbe';

export interface NetProbe {
  frame(frame: NetFrame): void;
}

export function installedProbe(): NetProbe | undefined {
  const p = (globalThis as Record<string, unknown>)[NET_PROBE_GLOBAL] as Partial<NetProbe> | undefined;
  return typeof p?.frame === 'function' ? (p as NetProbe) : undefined;
}
