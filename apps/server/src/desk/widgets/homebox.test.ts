/**
 * Stored `homebox:` widgets on screens (docs/decisions/home.md HOM-155): render as a calm `tone: 'off'` stand-in
 * saying no Home box is paired.
 */
import { DeskWidgetView } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { homeboxResolved, isHomeboxRef } from './homebox';

describe('stored homebox widgets (HOM-155)', () => {
  it('identifies homebox refs and renders a degraded stand-in in English and Dutch', () => {
    expect(isHomeboxRef('homebox:room:kitchen')).toBe(true);
    expect(isHomeboxRef('server:srv_1')).toBe(false);
    expect(isHomeboxRef(undefined)).toBe(false);

    const en = homeboxResolved('w_1', 'homebox:room:kitchen', 'en-GB');
    expect(DeskWidgetView.parse(en.view)).toEqual({
      kind: 'homebox',
      id: 'w_1',
      show: 'room',
      title: 'Room',
      tone: 'off',
      problem: { text: 'No Home box is paired.' },
    });
    expect(en.private).toBe(false);

    const scenesNl = homeboxResolved('w_2', 'homebox:room:kitchen', 'nl-NL', { part: 'scenes' });
    expect(DeskWidgetView.parse(scenesNl.view)).toEqual({
      kind: 'homebox',
      id: 'w_2',
      show: 'room',
      part: 'scenes',
      title: 'Scènes',
      tone: 'off',
      problem: { text: 'Er is geen Home-box gekoppeld.' },
    });

    const energy = homeboxResolved('w_3', 'homebox:energy', 'en');
    expect(DeskWidgetView.parse(energy.view)).toMatchObject({
      kind: 'homebox',
      show: 'energy',
      title: 'Energy now',
      tone: 'off',
    });
  });
});
