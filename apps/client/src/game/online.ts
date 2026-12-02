import { COMBAT, PLATEAU_WALKABLE, keepOnWalkable } from '@xianmi/shared';
import { NetSession } from '../net';
import { t } from '../ui/strings';

const MAX_NAME_LENGTH = 16;

export function createNetSessionFromUrl(search = location.search): NetSession | undefined {
  const params = new URLSearchParams(search);
  const url = params.get('server');
  if (!url) return undefined;
  const name = params.get('name')?.trim().slice(0, MAX_NAME_LENGTH) || t('wandererName');
  return new NetSession({
    url,
    name,
    constrain: (from, to) => keepOnWalkable(PLATEAU_WALKABLE, from, to, COMBAT.walkableEdgeMargin),
  });
}
