import { describe, expect, it } from 'vitest';
import { controlPhrase, deviceWords, evcsPhrase, phraseOn, VICTRON_CALL_WORDS, victronChange } from './words';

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

  it('names the device a change is on, so two inverters’ changes never read the same', () => {
    const ask = VICTRON_CALL_WORDS.ask;
    expect(ask('victron_set', { control: 'mode', value: 'off', service: 'inverter', unit: 288 })).toBe(
      'turn the inverter off (unit 288)',
    );
    expect(victronChange('victron_set', { control: 'mode', value: 'off', unit: 288 })?.title).toBe(
      'Turned the device off (unit 288)',
    );
    expect(
      phraseOn('turn the inverter off', 'mode', deviceWords({ device: 'Cabin', service: 'inverter' })),
    ).toBe('turn the inverter off (Cabin)');
    // The only one of its kind, without a name of its own, needs none; the GX's own settings are one of a kind.
    expect(deviceWords({ device: 'Inverter', service: 'inverter' })).toBeNull();
    expect(deviceWords({ device: 'Inverter 2', service: 'inverter' })).toBe('Inverter 2');
    expect(phraseOn('switch relay 1 on', 'relay', 'Cabin')).toBe('switch relay 1 on');
  });

  it('warns that an inverter switched off cuts the power, not a solar charger', () => {
    const note = VICTRON_CALL_WORDS.note;
    expect(note?.('victron_set', { control: 'mode', value: 'Off', service: 'vebus' })).toMatch(/loses power/);
    expect(note?.('victron_set', { control: 'mode', value: 'off', service: 'solarcharger' })).toBeNull();
    // A VE.Bus limit can reach both of a Quattro's inputs.
    expect(note?.('victron_set', { control: 'input_limit', value: 25, unit: 227, which: 1 })).toMatch(/both/);
    // A DC-DC converter may run as a power supply.
    expect(note?.('victron_set', { control: 'mode', value: 'off', service: 'dcdc', unit: 245 })).toMatch(
      /power supply/,
    );
    // Eco can cut a small load; the generator's autostart may start it at once.
    expect(note?.('victron_set', { control: 'mode', value: 'eco', unit: 288 })).toMatch(/lose power/);
    expect(note?.('victron_set', { control: 'generator_autostart', value: true })).toMatch(
      /start right away/,
    );
    expect(note?.('victron_set', { control: 'generator_autostart', value: false })).toMatch(
      /battery runs low/,
    );
    expect(note?.('victron_set', { control: 'mode', value: 'inverter_only', unit: 227 })).toMatch(
      /battery alone/,
    );
    // Charger only passes the grid through only while it takes it in: on the battery now, the output goes dark at once.
    const chargerOnly = note?.('victron_set', {
      control: 'mode',
      value: 'charger_only',
      unit: 227,
      service: 'vebus',
    });
    expect(chargerOnly).toMatch(/only while/);
    expect(chargerOnly).toMatch(/right away/);
    expect(chargerOnly).not.toMatch(/until it is switched back on/);
    // VE.Bus takes 0 A as passthrough: no limit at all on what the loads draw.
    const zero = { control: 'input_limit', value: 0, unit: 227, service: 'vebus', which: 1 };
    expect(note?.('victron_set', zero)).toMatch(/passes the supply straight through/);
    expect(note?.('victron_set', zero)).toMatch(/Quattro/);
    expect(VICTRON_CALL_WORDS.ask('victron_set', zero)).toMatch(/passthrough/);
    // DVCC's limit holds only the chargers it controls, and only while DVCC is on.
    expect(note?.('victron_set', { control: 'max_charge_current', value: 10 })).toMatch(/DVCC/);
    expect(note?.('victron_set', { control: 'max_charge_current', value: 10 })).toMatch(
      /may feed DC solar to the grid, even if it feeds none/,
    );
    expect(VICTRON_CALL_WORDS.ask('victron_set', { control: 'max_charge_current', value: 10 })).toMatch(
      /DVCC/,
    );
    // ESS's inverter limit is ignored in a power cut: named as the setting, and said so.
    const inverterLimit = { control: 'max_discharge_power', value: 500 };
    expect(note?.('victron_set', inverterLimit)).toMatch(/power cut/);
    expect(VICTRON_CALL_WORDS.ask('victron_set', inverterLimit)).toMatch(/ESS’s inverter power limit/);
    expect(note?.('victron_set', { control: 'max_discharge_power', value: 'none' })).toBeNull();
    // A manual generator run is never ended by the GX; a feed-in limit is a target, not a hard cap.
    expect(note?.('victron_set', { control: 'generator', value: true })).toMatch(/doesn’t end a manual run/);
    expect(note?.('victron_set', { control: 'max_feed_in', value: 0 })).toMatch(/target, not a hard cap/);
    expect(note?.('victron_set', { control: 'max_feed_in', value: 'none' })).toBeNull();
    // DC feed-in on takes the solar chargers out of DVCC's limit; off says nothing.
    expect(note?.('victron_set', { control: 'feed_in_dc', value: true })).toMatch(
      /no longer holds the solar chargers/,
    );
    expect(note?.('victron_set', { control: 'feed_in_dc', value: false })).toBeNull();
    // A Lynx Smart BMS opens its contactor in standby: whatever runs on the battery can go dark.
    expect(
      note?.('victron_set', { control: 'mode', value: 'standby', unit: 512, service: 'battery' }),
    ).toMatch(/lose power/);
  });

  it('refuses a device’s mode or input limit before anyone is asked, unless it names the device', () => {
    const refuses = VICTRON_CALL_WORDS.refuses;
    expect(refuses?.('victron_set', { control: 'mode', value: 'off' })).toMatch(/unit and service/);
    expect(refuses?.('victron_set', { control: 'mode', value: 'off', unit: 227 })).toMatch(
      /unit and service/,
    );
    expect(refuses?.('victron_set', { control: 'input_limit', value: 16, service: 'vebus' })).toMatch(
      /unit and service/,
    );
    expect(
      refuses?.('victron_set', { control: 'mode', value: 'off', unit: 227, service: 'vebus' }),
    ).toBeNull();
    // Controls with one of their kind (the GX's own settings) need no device.
    // An input limit finer than 0.1 A would be written rounded (a tiny one as 0 A, passthrough): refused before asking.
    const limit = { control: 'input_limit', unit: 227, service: 'vebus', which: 1 };
    expect(refuses?.('victron_set', { ...limit, value: 0.00000005 })).toMatch(/0\.1 A/);
    expect(refuses?.('victron_set', { ...limit, value: '16.55' })).toMatch(/0\.1 A/);
    expect(refuses?.('victron_set', { ...limit, value: 16.5 })).toBeNull();
    expect(refuses?.('victron_set', { ...limit, value: 0.3 })).toBeNull();
    expect(refuses?.('victron_set', { control: 'minimum_soc', value: 30 })).toBeNull();
    expect(refuses?.('victron_overview', {})).toBeNull();
  });
});
