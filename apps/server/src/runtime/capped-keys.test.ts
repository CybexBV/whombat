import { describe, expect, it } from 'vitest';
import { capGrants } from './capped-keys';

const g = (keyId: string, tier: 'can' | 'ask' | 'cannot') => ({ agentId: 'prn_dusty', keyId, tier }) as never;

describe('a capped turn’s keys', () => {
  it('asks for every Go ahead key that changes something, and keeps the looking keys', () => {
    const out = capGrants([
      g('canvas.write', 'can'),
      g('mail.read', 'can'),
      g('deploy.production', 'cannot'),
    ]);
    expect(out.map((x: { keyId: string; tier: string }) => [x.keyId, x.tier])).toEqual([
      ['canvas.write', 'ask'],
      ['mail.read', 'can'],
      ['deploy.production', 'cannot'],
    ]);
  });

  it('keeps a looking key a capped bundle brought in at Go ahead', () => {
    const out = capGrants([g('browser.use', 'can')]) as { keyId: string; tier: string }[];
    expect(out).toContainEqual(expect.objectContaining({ keyId: 'browser.use', tier: 'ask' }));
    expect(out).toContainEqual(expect.objectContaining({ keyId: 'web.browse', tier: 'can' }));
  });

  it('leaves a key the agent holds itself as it is', () => {
    const out = capGrants([g('browser.use', 'can'), g('web.browse', 'cannot')]) as {
      keyId: string;
      tier: string;
    }[];
    expect(out.filter((x) => x.keyId === 'web.browse')).toEqual([
      expect.objectContaining({ tier: 'cannot' }),
    ]);
  });
});
