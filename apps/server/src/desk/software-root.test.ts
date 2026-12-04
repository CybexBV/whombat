import type { DeskWidget } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { SoftwarePageBody, withSources } from './software-root';

const widgets = (): DeskWidget[] => [
  {
    id: 'w_software',
    type: 'software',
    opts: { builds: 'con_builds01', lock: 'hide' },
    x: 0,
    y: 0,
    w: 16,
    h: 9,
  },
  { id: 'w_clock', type: 'clock', opts: {}, x: 0, y: 0, w: 4, h: 2 },
];

describe('the Software page as support sets it up', () => {
  it('takes at most two machines by their server ids, or null to let the page choose', () => {
    expect(SoftwarePageBody.parse({ machines: ['the-dragon', 'the-beast'] }).machines).toEqual([
      'the-dragon',
      'the-beast',
    ]);
    expect(SoftwarePageBody.parse({ machines: null }).machines).toBeNull();
    expect(SoftwarePageBody.parse({}).machines).toBeUndefined();
    expect(SoftwarePageBody.safeParse({ machines: ['a', 'b', 'c'] }).success).toBe(false);
    expect(SoftwarePageBody.safeParse({ machines: ['two,ids'] }).success).toBe(false);
    expect(SoftwarePageBody.safeParse({ machines: ['x'.repeat(60)] }).success).toBe(false);
  });

  it('keeps the machines in the widget’s options as the builds are kept, and leaves what isn’t given', () => {
    const set = withSources(widgets(), { machines: ['the-dragon', 'the-beast'] });
    expect(set[0]?.opts).toEqual({ builds: 'con_builds01', lock: 'hide', machines: 'the-dragon,the-beast' });
    expect(set[1]?.opts).toEqual({});
    expect(withSources(set, { machines: null })[0]?.opts).toEqual({ builds: 'con_builds01', lock: 'hide' });
    expect(withSources(set, { machines: [] })[0]?.opts).not.toHaveProperty('machines');
    expect(withSources(set, { builds: null })[0]?.opts).toEqual({
      lock: 'hide',
      machines: 'the-dragon,the-beast',
    });
    expect(withSources(set, {})).toBe(set);
  });
});
