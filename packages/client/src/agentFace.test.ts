import { AGENT_FACES } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { agentFaceStyle } from './agentFace';

describe('the stored face is the way of talking', () => {
  it('describes how every way of talking sounds', () => {
    for (const face of AGENT_FACES) expect(agentFaceStyle(face).trim()).not.toBe('');
    expect(new Set(AGENT_FACES.map(agentFaceStyle)).size).toBe(AGENT_FACES.length);
    expect(agentFaceStyle('neo')).toContain('The Matrix');
  });
});
