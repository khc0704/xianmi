import { describe, expect, it } from 'vitest';
import { OFFLINE_FALLBACK_SECONDS, createNetSessionFromUrl, linkState } from './online';

describe('linkState', () => {
  it('maps the client status to what the player is told', () => {
    expect(linkState('connecting', false, false, 1)).toBe('connecting');
    expect(linkState('handshaking', false, false, 1)).toBe('connecting');
    expect(linkState('reconnecting', false, false, 1)).toBe('reconnecting');
    expect(linkState('reconnecting', false, true, 1)).toBe('reconnecting');
    expect(linkState('online', true, true, 0)).toBe('online');
    expect(linkState('closed', false, true, 0)).toBe('offline');
  });

  it('falls back to solo play after a long outage', () => {
    expect(linkState('reconnecting', false, true, OFFLINE_FALLBACK_SECONDS - 0.1)).toBe('reconnecting');
    expect(linkState('reconnecting', false, true, OFFLINE_FALLBACK_SECONDS)).toBe('offline');
    expect(linkState('connecting', false, false, OFFLINE_FALLBACK_SECONDS + 1)).toBe('offline');
  });
});

describe('createNetSessionFromUrl', () => {
  it('stays offline without the server flag', () => {
    expect(createNetSessionFromUrl('?arena=0')).toBeUndefined();
  });
});
