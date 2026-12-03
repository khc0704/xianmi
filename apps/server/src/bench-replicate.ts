import { ZoneRoom } from './zone-room';
import { ZoneRoom as BaselineRoom } from './zone-room-baseline';
import { roomOptions } from './test-util';
import { encodeMovementInput, jsonCodec, binaryCodec, type S2CMessage } from '@xianmi/shared/protocol';

function run(Room: any, label: string, rates: boolean, codec: any) {
  const opts = roomOptions({ aoiEnterRadius: 60, aoiLeaveRadius: 70, aoiMaxEntities: 96, capacity: 400, ...(rates ? { updateRates: { nearRadius: 20, midRadius: 40, midEvery: 2, farEvery: 3 } } : {}) });
  const room = new Room(opts);
  let bytes = 0;
  const players: any[] = [];
  for (let i = 0; i < 200; i++) {
    const a = i * 2.39996, r = 45 * Math.sqrt((i + 0.5) / 200);
    const sink = { send(m: S2CMessage) { const e = codec.encode(m); bytes += typeof e === 'string' ? e.length : e.length; }, congested: () => false };
    players.push(room.join(`pl_${i}`, `p${i}`, sink, { at: { x: Math.cos(a) * r, z: Math.sin(a) * r } }));
  }
  const seq = new Array(200).fill(0);
  const t0 = performance.now();
  const ticks = 600;
  for (let t = 0; t < ticks; t++) {
    players.forEach((p, i) => room.queueInput(p, encodeMovementInput(seq[i]++, { moveX: Math.cos(t / 30 + i), moveZ: Math.sin(t / 30 + i), toggleFlight: false })));
    room.step();
  }
  const ms = (performance.now() - t0) / ticks;
  console.log(label.padEnd(28), 'ms/tick', ms.toFixed(2), 'KB/s/client', (bytes / 200 / (ticks / 30) / 1024).toFixed(2));
}
for (let k = 0; k < 4; k++) {
  run(BaselineRoom, 'baseline json', false, jsonCodec);
  run(ZoneRoom, 'new json rates off', false, jsonCodec);
  run(ZoneRoom, 'new binary rates off', false, binaryCodec);
  run(ZoneRoom, 'new binary rates on', true, binaryCodec);
}
