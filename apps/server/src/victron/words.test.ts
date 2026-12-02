import { describe, expect, it } from 'vitest';
import { controlPhrase, evcsPhrase, VICTRON_CALL_WORDS } from './words';

describe('the words of a Victron change', () => {
  it('reads a value the way the controls take it, and says nothing for one they refuse', () => {
    expect(controlPhrase('relay', 'on', 2)).toBe('switch relay 2 on');
    // Open or closed depends on how the relay is set: not taken as on or off.
    expect(controlPhrase('relay', 'closed', 2)).toBeNull();
    expect(controlPhrase('relay', 'maybe', 1)).toBeNull();
    expect(controlPhrase('mode', 'Charger only', undefined, 'vebus')).toBe(
      'switch the inverter/charger to charger only',
    );
    expect(controlPhrase('dynamic_ess', 'node_red')).toBeNull();
    expect(controlPhrase('ev_mode', 'turbo')).toBeNull();
    expect(controlPhrase('max_feed_in', 'None')).toBe('remove ESS’s grid feed-in limit');
    expect(controlPhrase('grid_setpoint', 'lots')).toBeNull();
    expect(controlPhrase('input_limit', '16', 2)).toBe('set the AC input limit of input 2 to 16 A');
    expect(evcsPhrase('charging', 'stop')).toBe('turn car charging off');
    expect(evcsPhrase('mode', 'Auto')).toBe('set the charging station to auto');
    expect(evcsPhrase('mode', 'turbo')).toBeNull();
  });

  it('warns that an inverter switched off cuts the power, not a solar charger', () => {
    const note = VICTRON_CALL_WORDS.note;
    expect(note?.('victron_set', { control: 'mode', value: 'Off', service: 'vebus' })).toMatch(/loses power/);
    expect(note?.('victron_set', { control: 'mode', value: 'off', service: 'solarcharger' })).toBeNull();
  });
});
