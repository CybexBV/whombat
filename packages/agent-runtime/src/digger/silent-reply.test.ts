/**
 * Digger keeps a reply that is only the silent marker silent, even after a nudge. It can't import the runner's marker
 * (the dependency runs the other way), so this checks the two stay the same word.
 */
import { SILENT_REPLY } from '@whombat/digger/loop';
import { describe, expect, it } from 'vitest';
import { NO_REPLY } from '../persona/prompt';

describe('silent reply marker', () => {
  it('is the same word in Digger and in the runner’s prompt', () => {
    expect(SILENT_REPLY).toBe(NO_REPLY);
  });
});
