import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TALK_FACES } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { VOICE_FACES } from './voiceUrls';

describe('Dusty dressed for each way of talking', () => {
  it('has a picture for every way of talking offered, and only those', () => {
    expect([...VOICE_FACES]).toEqual([...TALK_FACES]);
    for (const face of VOICE_FACES)
      expect(existsSync(fileURLToPath(new URL(`../art/voices/${face}.webp`, import.meta.url)))).toBe(true);
  });
});
