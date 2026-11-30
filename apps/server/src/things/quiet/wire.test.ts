/** A held page's head and whether its badge says the hold, decided before the page is translated. */
import type { KeptQuiet, ThingCause } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { heldPage } from './wire';

const kept: KeptQuiet = {
  id: 'w1',
  words: 'Quiet until 23:00 · Moving the NAS',
  since: '2026-11-29T10:00:00.000Z',
  until: '2026-11-29T22:00:00.000Z',
  canEnd: true,
};
const down: ThingCause = {
  thing: 'server:pve-02',
  name: 'pve-02',
  words: 'Not answering while pve-02 is down',
};

describe('heldPage', () => {
  it('says the badge is the hold when the cause’s words are the badge', () => {
    const held = heldPage({ causedBy: down }, { status: 'bad', badge: 'Needs a look' });
    expect(held.head).toEqual({ status: 'unknown', badge: down.words });
    expect(held.fields.badgeIsHold).toBe(true);
  });

  it('keeps a kept-quiet page’s own badge, and says whether it is the window’s first words', () => {
    expect(heldPage({ keptQuiet: kept }, { status: 'ok', badge: 'Running fine' }).fields.badgeIsHold).toBe(
      false,
    );
    expect(
      heldPage({ keptQuiet: kept }, { status: 'ok', badge: 'Quiet until 23:00' }).fields.badgeIsHold,
    ).toBe(true);
  });

  it('says no while nothing holds it', () => {
    const held = heldPage({}, { status: 'ok', badge: 'Running fine' });
    expect(held.head).toEqual({ status: 'ok', badge: 'Running fine' });
    expect(held.fields).toEqual({ badgeIsHold: false });
  });
});
