import { describe, expect, it } from 'vitest';
import {
  QuietPushes,
  REMOTE_HELP_STALE_MS,
  REMOTE_HELP_VISIT_QUIET_MS,
  remoteHelpEventFresh,
} from './remote-help';

const NOW = Date.parse('2026-12-12T12:00:00Z');

describe('remoteHelpEventFresh', () => {
  it('tells about events of the last hour only; a time that doesn’t read is old', () => {
    expect(remoteHelpEventFresh('2026-12-12T11:59:00Z', NOW)).toBe(true);
    expect(remoteHelpEventFresh(new Date(NOW - REMOTE_HELP_STALE_MS).toISOString(), NOW)).toBe(true);
    expect(remoteHelpEventFresh(new Date(NOW - REMOTE_HELP_STALE_MS - 1).toISOString(), NOW)).toBe(false);
    expect(remoteHelpEventFresh('not a time', NOW)).toBe(false);
    expect(remoteHelpEventFresh('', NOW)).toBe(false);
    // The service and the box share a clock: a moment ahead is still now.
    expect(remoteHelpEventFresh('2026-12-12T12:00:01Z', NOW)).toBe(true);
  });
});

describe('QuietPushes', () => {
  it('one push per visitor in 12 hours; another visitor pushes at once', () => {
    const quiet = new QuietPushes();
    expect(quiet.due('Sam', NOW)).toBe(true);
    expect(quiet.due('Sam', NOW + 60_000)).toBe(false);
    expect(quiet.due('Robin', NOW + 60_000)).toBe(true);
    expect(quiet.due('Sam', NOW + REMOTE_HELP_VISIT_QUIET_MS - 1)).toBe(false);
    expect(quiet.due('Sam', NOW + REMOTE_HELP_VISIT_QUIET_MS)).toBe(true);
    // A push that didn't wait counts from when it went.
    expect(quiet.due('Sam', NOW + REMOTE_HELP_VISIT_QUIET_MS + 1)).toBe(false);
  });

  it('takes its own quiet time', () => {
    const quiet = new QuietPushes(1_000);
    expect(quiet.due('Sam', 0)).toBe(true);
    expect(quiet.due('Sam', 999)).toBe(false);
    expect(quiet.due('Sam', 1_000)).toBe(true);
  });
});
