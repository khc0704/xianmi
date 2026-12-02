export interface Listener {
  x: number;
  z: number;
  yaw?: number;
}

export interface Placement {
  pan: number;
  gain: number;
  lowpass: number;
  distance: number;
}

export const SPATIAL = {
  panWidth: 12,
  panMax: 0.8,
  refDistance: 5,
  rolloff: 0.9,
  maxDistance: 45,
  airNear: 10,
  airFar: 40,
  airCutoffFar: 2500,
} as const;

export const CENTER: Placement = { pan: 0, gain: 1, lowpass: 0, distance: 0 };

/** Pan, distance gain and air-absorption cutoff (0 = none) of a ground point relative to the listener. */
export function place(listener: Listener, x: number, z: number): Placement {
  const dx = x - listener.x;
  const dz = z - listener.z;
  const yaw = listener.yaw ?? 0;
  const lateral = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const distance = Math.hypot(dx, dz);
  const S = SPATIAL;
  const pan = Math.max(-1, Math.min(1, lateral / S.panWidth)) * S.panMax;
  const gain =
    distance >= S.maxDistance
      ? 0
      : distance <= S.refDistance
        ? 1
        : S.refDistance / (S.refDistance + S.rolloff * (distance - S.refDistance));
  const air = (distance - S.airNear) / (S.airFar - S.airNear);
  const lowpass = air <= 0 ? 0 : 20000 * (S.airCutoffFar / 20000) ** Math.min(1, air);
  return { pan, gain, lowpass, distance };
}
