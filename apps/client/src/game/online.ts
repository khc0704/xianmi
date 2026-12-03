import { COMBAT, PLATEAU_WALKABLE, keepOnWalkable } from '@xianmi/shared';
import { jsonCodec } from '@xianmi/shared/protocol';
import { NetSession, type Constrain, type NetStatus } from '../net';
import { t } from '../ui/strings';

const MAX_NAME_LENGTH = 16;

export const walkableConstrain: Constrain = (from, to) =>
  keepOnWalkable(PLATEAU_WALKABLE, from, to, COMBAT.walkableEdgeMargin);

export function createNetSessionFromUrl(search = location.search): NetSession | undefined {
  const params = new URLSearchParams(search);
  const url = params.get('server');
  if (!url) return undefined;
  const name = params.get('name')?.trim().slice(0, MAX_NAME_LENGTH) || t('wandererName');
  return new NetSession({
    url,
    name,
    ...(params.get('codec') === 'json' ? { codec: jsonCodec } : {}),
    constrain: walkableConstrain,
  });
}

export type LinkState = 'connecting' | 'reconnecting' | 'online' | 'offline';

export const OFFLINE_FALLBACK_SECONDS = 6;

export function linkState(
  status: NetStatus,
  online: boolean,
  everOnline: boolean,
  downSeconds: number,
): LinkState {
  if (online) return 'online';
  if (status === 'closed' || downSeconds >= OFFLINE_FALLBACK_SECONDS) return 'offline';
  return everOnline || status === 'reconnecting' ? 'reconnecting' : 'connecting';
}
