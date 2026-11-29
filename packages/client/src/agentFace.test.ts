import { AGENT_FACES, TALK_FACES } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { agentFaceStyle, agentFaceStyleIn, agentTalkName, agentTalkSample } from './agentFace';

describe('the stored face is the way of talking', () => {
  it('describes how every way of talking sounds, each in its own words', () => {
    for (const locale of ['en', 'nl']) {
      for (const face of TALK_FACES) {
        expect(agentFaceStyleIn(face, locale).trim()).not.toBe('');
        expect(agentTalkName(face, locale).trim()).not.toBe('');
      }
      expect(new Set(TALK_FACES.map((f) => agentFaceStyleIn(f, locale))).size).toBe(TALK_FACES.length);
      expect(new Set(TALK_FACES.map((f) => agentTalkName(f, locale))).size).toBe(TALK_FACES.length);
      expect(new Set(TALK_FACES.map((f) => agentTalkSample(f, locale).answer)).size).toBe(TALK_FACES.length);
    }
    expect(agentFaceStyle('neo')).toContain('The Matrix');
    expect(agentTalkSample('neo').answer).toContain('Matrix');
  });

  it('reads a face no longer offered as plain', () => {
    expect(TALK_FACES).not.toContain('skipper');
    expect(AGENT_FACES).toContain('skipper');
    expect(agentFaceStyle('skipper')).toBe(agentFaceStyle('dusty'));
    expect(agentTalkName('skipper', 'nl')).toBe('Gewoon');
    expect(agentTalkSample('skipper').answer).toBe(agentTalkSample('dusty').answer);
  });
});
