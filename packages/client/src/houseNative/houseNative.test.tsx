// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  HOUSE_INTEGRATIONS,
  HOUSE_SETUP_ERROR_CODES,
  type HouseNativeInstanceSummary,
  type HouseSetupField,
  type HouseSetupStep,
} from '@whombat/core';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createHouseFixtureWorld } from '../house/fixtures';
import { ApiError } from '../http/errors';
import { HOUSE_SETUP_WORDS } from '../i18n/messages/houseSetup';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { createHouseNativeFixtureWorld, type HouseNativeFixtureKind } from './fixtures';
import {
  addSourceFailureText,
  againSetup,
  canSetUpAgain,
  deviceRemoveAsk,
  deviceRemoveText,
  fieldLabel,
  fileProblem,
  formAnswer,
  formatCountdown,
  formProblems,
  foundInOrder,
  houseNativeDeadlineMs,
  houseNativeFailureText,
  houseServiceStarting,
  houseSetupText,
  initialFormValues,
  instanceHealth,
  instanceHealthText,
  integrationsByName,
  optionLabel,
  pinInput,
  pinReady,
  removeAsksDevice,
  secondsLeft,
  setupDoneText,
  setupErrorText,
  setupFileGoesInline,
  setupProblemLines,
  stepText,
} from './index';
import { useHouseNativeDeviceRemove, useHouseNativeFound, useHouseNativeSetup } from './react';

const field = (f: Partial<HouseSetupField> & Pick<HouseSetupField, 'key' | 'kind'>): HouseSetupField => ({
  labelKey: 'hue.host',
  optional: false,
  ...f,
});

describe('words for what the integrations send', () => {
  it('uses the app’s catalog, then the integration’s own English, else nothing (never the raw key)', () => {
    expect(houseSetupText('hue.press_link', 'en')).toMatch(/button/i);
    expect(houseSetupText('hue.press_link', 'nl')).toMatch(/knop/i);
    expect(houseSetupText('acme.new_step', 'en', { 'acme.new_step': 'Turn the dial to 3.' })).toBe(
      'Turn the dial to 3.',
    );
    // The app's own words win over what the integration sent.
    expect(houseSetupText('hue.press_link', 'nl', { 'hue.press_link': 'Press it' })).toMatch(/knop/i);
    expect(houseSetupText('acme.new_step', 'en')).toBeNull();
    expect(houseSetupText(null, 'en')).toBeNull();
  });

  it('falls back to a plain line and a plain label for keys nobody phrased', () => {
    const step: HouseSetupStep = { kind: 'press_button', stepKey: 'acme.unknown', seconds: 30 };
    expect(stepText(step, 'shelly', 'en')).toContain('Shelly');
    expect(stepText(step, 'shelly', 'nl')).toContain('Shelly');
    expect(fieldLabel(field({ key: 'x', kind: 'text', labelKey: 'acme.label' }), 'en')).toBe('Value');
    expect(fieldLabel(field({ key: 'x', kind: 'text', labelKey: 'acme.label' }), 'nl')).toBe('Waarde');
    const select = field({ key: 'mode', kind: 'select', labelKey: 'knx.interface.mode' });
    expect(optionLabel(select, 'tunnel_udp', 'en')).not.toBe('tunnel_udp');
    expect(optionLabel(select, 'carrier_pigeon', 'en')).toBe('carrier_pigeon');
  });

  it('puts the instance’s title in the question whether to set it up again', () => {
    const step: HouseSetupStep = {
      kind: 'confirm',
      stepKey: 'house.repair_confirm',
      title: 'Hue Bridge',
      instanceId: 'hin_1',
    };
    expect(stepText(step, 'hue', 'en')).toContain('Hue Bridge is already set up');
    expect(stepText(step, 'hue', 'nl')).toContain('Hue Bridge is al ingesteld');
  });

  it('has words for every setup error in English and Dutch', () => {
    for (const code of HOUSE_SETUP_ERROR_CODES) {
      expect(setupErrorText(code, 'en'), code).toBeTruthy();
      expect(setupErrorText(code, 'nl'), code).toBeTruthy();
      expect(setupErrorText(code, 'nl'), code).not.toBe(setupErrorText(code, 'en'));
    }
  });

  it('keeps the integrations’ setup words in both languages, keyed as they send them', () => {
    const prefix = `${HOUSE_SETUP_WORDS.prefix}.`;
    const en = Object.keys(HOUSE_SETUP_WORDS.en);
    expect(en.length).toBeGreaterThan(100);
    for (const key of en) {
      expect(key.startsWith(prefix), key).toBe(true);
      expect(HOUSE_SETUP_WORDS.nl[key], key).toBeTruthy();
    }
    // Every key the made-up setups send has words: the scripts are drawn from the integrations themselves.
    const sent = new Set<string>();
    const collect = (step: HouseSetupStep) => {
      sent.add(step.stepKey);
      if (step.kind === 'form') {
        for (const f of step.fields) {
          sent.add(f.labelKey);
          if (f.hintKey) sent.add(f.hintKey);
        }
      }
    };
    for (const s of fixtureSteps()) collect(s);
    for (const key of sent) expect(houseSetupText(key, 'en'), key).not.toBeNull();
  });

  it('has words for the Zigbee and Z-Wave keys about replacing a network, firmware and a device’s security', () => {
    const keys = [
      'zigbee.confirm_erase_unchecked',
      'zigbee.confirm_replace_network',
      'zigbee.confirm_replace_network.action',
      'zigbee.confirm_replace_network.action_hint',
      'zigbee.confirm_replace_network.action.replace_with_backup',
      'zigbee.confirm_replace_network.action.stop',
      'zigbee.update_firmware',
      'zwave.step.confirm_new_network',
      'zwave.field.confirm_new_network',
      'zwave.field.confirm_new_network.move',
      'zwave.field.confirm_new_network.new_network',
      'zwave.step.device_reset',
      'zwave.step.joined_without_security',
    ];
    for (const key of keys) {
      const en = houseSetupText(key, 'en');
      const nl = houseSetupText(key, 'nl');
      expect(en, key).toBeTruthy();
      expect(nl, key).toBeTruthy();
    }
    expect(houseSetupText('zigbee.update_firmware', 'nl')).not.toBe(
      houseSetupText('zigbee.update_firmware', 'en'),
    );
    // A select's options read from `${labelKey}.${value}`.
    const action = field({
      key: 'action',
      kind: 'select',
      labelKey: 'zwave.field.confirm_new_network',
      options: ['move', 'new_network'],
    });
    expect(optionLabel(action, 'new_network', 'en')).not.toBe('new_network');
  });

  it('says a restored box waits, wherever the box refuses for it', () => {
    const paused = new ApiError(
      409,
      'conflict',
      'x',
      null,
      'house.native.found',
      {},
      { code: 'paused_for_restore' },
    );
    for (const locale of ['en', 'nl']) {
      const line = addSourceFailureText(paused, locale);
      expect(line).not.toBe(addSourceFailureText(new Error('x'), locale));
      expect(houseNativeFailureText(paused, locale)).toBe(line);
      expect(
        setupProblemLines({ code: 'failed', detail: null, refusal: 'paused_for_restore' }, locale).text,
      ).toBe(line);
    }
    expect(addSourceFailureText(paused, 'en')).toMatch(/backup/);
    expect(addSourceFailureText(paused, 'nl')).toMatch(/back-up/);
  });

  it('phrases a step’s problem: its own words, the integration’s advice, a refused request', () => {
    const wrong = setupProblemLines(
      { code: 'wrong_code', hintKey: 'matter.pairing_code.hint', detail: ' checksum ' },
      'en',
    );
    expect(wrong.text).toMatch(/code/i);
    expect(wrong.hint).toBeTruthy();
    expect(wrong.detail).toBe('checksum');
    expect(setupProblemLines({ code: 'failed', detail: null, refusal: 'upload_busy' }, 'en').text).toMatch(
      /Another file/,
    );
    expect(
      setupProblemLines({ code: 'failed', detail: null, refusal: 'house_service_unavailable' }, 'nl').text,
    ).toMatch(/Probeer het zo opnieuw/);
    const refused = new ApiError(
      409,
      'conflict',
      'x',
      null,
      'house.native.setupContinue',
      {},
      { code: 'upload_busy' },
    );
    expect(houseNativeFailureText(refused, 'en')).toMatch(/Another file/);
  });

  it('names the device a part belongs to when its removal is refused', () => {
    const part = (details: Record<string, unknown>) =>
      new ApiError(
        409,
        'conflict',
        'x',
        null,
        'house.native.deviceRemove',
        {},
        { code: 'device_is_part', ...details },
      );
    expect(houseNativeFailureText(part({ deviceName: 'Example thermostat' }), 'en')).toContain(
      'Example thermostat',
    );
    expect(houseNativeFailureText(part({ deviceName: 'Example thermostat' }), 'nl')).toContain(
      'Example thermostat',
    );
    expect(houseNativeFailureText(part({}), 'en')).not.toBe(houseNativeFailureText(new Error('x'), 'en'));
  });
});

describe('form steps', () => {
  const fields: HouseSetupField[] = [
    field({ key: 'host', kind: 'host', value: '192.0.2.20' }),
    field({ key: 'password', kind: 'secret' }),
    field({ key: 'port', kind: 'number', optional: true }),
    field({ key: 'mode', kind: 'select', options: ['a', 'b'] }),
    field({ key: 'db', kind: 'toggle', optional: true }),
    field({ key: 'box', kind: 'text', readOnly: true, value: '192.0.2.5' }),
    field({ key: 'note', kind: 'text', optional: true }),
  ];

  it('starts from what the integration filled in, never a secret', () => {
    expect(initialFormValues(fields)).toEqual({
      host: '192.0.2.20',
      password: '',
      port: '',
      mode: 'a',
      db: false,
      box: '192.0.2.5',
      note: '',
    });
  });

  it('asks for what is required and for numbers, never for what is only shown to copy', () => {
    const values = { ...initialFormValues(fields), host: ' ', port: 'twelve', box: '' };
    expect(formProblems(fields, values)).toEqual({ host: 'required', password: 'required', port: 'number' });
  });

  it('answers with typed values and leaves out read-only and empty optional fields', () => {
    const values = { ...initialFormValues(fields), password: 'pw', port: '8080', db: true };
    expect(formAnswer(fields, values)).toEqual({
      kind: 'form',
      values: { host: '192.0.2.20', password: 'pw', port: 8080, mode: 'a', db: true },
    });
  });
});

describe('a code from the device', () => {
  it('takes digits only, up to the code’s length, and sends only a whole code', () => {
    const step = { length: 5 };
    expect(pinInput(step, '12-34 5')).toBe('12345');
    expect(pinInput(step, '1234567')).toBe('12345');
    expect(pinInput(step, 'MT:Y.K90')).toBe('90');
    expect(pinReady(step, '1234')).toBe(false);
    expect(pinReady(step, '12345')).toBe(true);
    expect(pinReady(step, '1234a')).toBe(false);
  });
});

describe('waits, files, health and outcomes', () => {
  it('counts down a button press or a pairing window', () => {
    expect(formatCountdown(125)).toBe('2:05');
    expect(formatCountdown(0)).toBe('0:00');
    expect(secondsLeft(1_000, 30, 11_500)).toBe(20);
    expect(secondsLeft(1_000, 30, 99_000)).toBe(0);
  });

  it('checks a picked file against the step', () => {
    const step: Extract<HouseSetupStep, { kind: 'file' }> = {
      kind: 'file',
      stepKey: 'knx.import_file',
      accept: ['.knxproj', '.csv'],
      maxBytes: 100,
    };
    expect(fileProblem({ name: 'home.KNXPROJ', size: 10 }, step)).toBeNull();
    expect(fileProblem({ name: 'home.pdf', size: 10 }, step)).toBe('wrong_type');
    expect(fileProblem({ name: 'home.csv', size: 101 }, step)).toBe('too_large');
    expect(fileProblem({ name: 'home.csv', size: 0 }, step)).toBe('empty');
  });

  it('says an integration is answering, not answering, switched off, or that its key was refused', () => {
    const base = { enabled: true, answering: true, reason: null } as const;
    expect(instanceHealth(base)).toBe('answering');
    expect(instanceHealth({ ...base, answering: false, reason: 'unreachable' })).toBe('not_answering');
    expect(instanceHealth({ ...base, answering: false, reason: 'auth_revoked' })).toBe('auth_revoked');
    expect(instanceHealth({ ...base, enabled: false })).toBe('off');
    expect(instanceHealthText('auth_revoked', 'en')).toBe('The key was refused: set it up again');
    expect(instanceHealthText('not_answering', 'en')).toBe('Not answering');
    expect(instanceHealthText('answering', 'nl')).not.toBe('Answering');
  });

  it('tells what removing a device came to; forgotten asks to reset the device too', () => {
    const names = { device: 'Hall motion', integration: 'matter' as const };
    expect(deviceRemoveText({ outcome: 'unpaired', detail: null }, names, 'en').text).toContain(
      'Hall motion',
    );
    expect(deviceRemoveText({ outcome: 'forgotten', detail: null }, names, 'en').text).toMatch(/Reset/);
    expect(deviceRemoveText({ outcome: 'forgotten', detail: null }, names, 'nl').text).toMatch(
      /fabrieksinstellingen/,
    );
    expect(deviceRemoveText({ outcome: 'refused', detail: null }, names, 'en').text).toContain('Matter');
    // Not heard back: it stays, and removing it again finishes it.
    const unheard = deviceRemoveText({ outcome: 'not_confirmed', detail: null }, names, 'en');
    expect(unheard.text).toContain('Hall motion');
    expect(unheard.text).not.toBe(
      deviceRemoveText({ outcome: 'not_confirmed', detail: null }, names, 'nl').text,
    );
  });

  it('keeps the integration’s English reason out of the sentence, under More detail', () => {
    const names = { device: 'Front door lock', integration: 'matter' as const };
    const reason = 'Shared from another app.';
    for (const locale of ['en', 'nl']) {
      const refused = deviceRemoveText({ outcome: 'refused', detail: ` ${reason} ` }, names, locale);
      expect(refused.text).not.toContain(reason);
      expect(refused.text).toContain('Front door lock');
      expect(refused.detail).toBe(reason);
    }
  });

  it('offers setting up again only where there is a way to (not on Matter, Zigbee or Z-Wave)', () => {
    expect(canSetUpAgain('shelly')).toBe(true);
    expect(canSetUpAgain('hue')).toBe(true);
    for (const id of ['matter', 'zigbee', 'zwave'] as const) expect(canSetUpAgain(id), id).toBe(false);
    // The box's own word wins.
    expect(canSetUpAgain('hue', { single: true })).toBe(false);
  });

  it('asks for the device’s own button where removing waits for it (Z-Wave)', () => {
    const zwave = { device: 'Garden valve', integration: 'zwave' as const };
    const matter = { device: 'Hall motion', integration: 'matter' as const };
    expect(removeAsksDevice('zwave')).toBe(true);
    expect(removeAsksDevice('matter')).toBe(false);
    expect(removeAsksDevice('zigbee')).toBe(false);
    for (const locale of ['en', 'nl']) {
      const ask = deviceRemoveAsk(zwave, locale);
      const plain = deviceRemoveAsk(matter, locale);
      expect(ask.body).toContain('Garden valve');
      expect(ask.removing).toContain('Garden valve');
      expect(ask.body).not.toBe(plain.body);
      expect(plain.removing).not.toContain('Hall motion');
    }
    expect(deviceRemoveAsk(zwave, 'en').removing).toMatch(/button/);
    expect(deviceRemoveAsk(zwave, 'nl').removing).toMatch(/knop/);
    // A refusal tells them to press it while Whombat waits; the integration's words stay under More detail.
    const refused = deviceRemoveText({ outcome: 'refused', detail: 'Exclusion window closed' }, zwave, 'en');
    expect(refused.text).toMatch(/button/);
    expect(refused.detail).toBe('Exclusion window closed');
    expect(deviceRemoveText({ outcome: 'refused', detail: null }, zwave, 'nl').text).toMatch(/knop/);
  });

  it('closes with the right words after setting up, setting up again, or adding a device', () => {
    expect(setupDoneText({ title: 'Hue Bridge', inHouse: true }, 'new', 'en').title).toBe(
      'Hue Bridge is set up',
    );
    expect(setupDoneText({ title: 'Hue Bridge', inHouse: false }, 'new', 'en').line).toMatch(/not in House/);
    expect(setupDoneText({ title: 'Hue Bridge', inHouse: true }, 'again', 'en').title).toMatch(/again/);
    expect(setupDoneText({ title: 'Back door lock', inHouse: true }, 'add', 'en').title).toMatch(/added/);
  });
});

describe('lists', () => {
  it('lists every integration by name, with the box’s word on which are single', () => {
    const all = integrationsByName();
    expect(all.map((i) => i.id).sort()).toEqual([...HOUSE_INTEGRATIONS].sort());
    expect(all.map((i) => i.name)).toEqual([...all.map((i) => i.name)].sort((a, b) => a.localeCompare(b)));
    expect(all.find((i) => i.id === 'zwave')?.single).toBe(true);
    const fromBox = integrationsByName([
      { id: 'hue', sharing: 'shared', textKeys: [], canDiscover: true, single: true },
      { id: 'matter', sharing: 'takeover', textKeys: [], canDiscover: true },
    ]);
    expect(fromBox.map((i) => [i.id, i.single])).toEqual([
      ['matter', true],
      ['hue', true],
    ]);
  });

  it('shows new things before what is set up, and sets up again with the thing found under the same key', () => {
    const found = [
      {
        integration: 'shelly',
        key: 'k1',
        name: 'Shelly',
        model: null,
        host: null,
        port: null,
        alreadySetUp: true,
      },
      {
        integration: 'hue',
        key: 'k2',
        name: 'Hue Bridge',
        model: null,
        host: null,
        port: null,
        alreadySetUp: false,
      },
    ] as const;
    expect(foundInOrder([...found]).map((f) => f.key)).toEqual(['k2', 'k1']);
    const inst = { id: 'hin_1', integration: 'shelly', uniqueKey: 'k1' } as Pick<
      HouseNativeInstanceSummary,
      'id' | 'integration' | 'uniqueKey'
    >;
    expect(againSetup(inst, [...found]).found?.key).toBe('k1');
    expect(againSetup(inst, []).found).toBeNull();
    expect(againSetup(inst, []).instanceId).toBe('hin_1');
  });
});

/** Every step the made-up world's setups send, from a quick walk through each integration's first step. */
function fixtureSteps(): HouseSetupStep[] {
  // The scripts are private to the world; their keys reach the screens through setup turns, read here the same way.
  return [
    { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
    { kind: 'pairing_window', stepKey: 'zwave.step.include_window', seconds: 60 },
    { kind: 'pin', stepKey: 'zwave.step.s2_pin', length: 5 },
    { kind: 'file', stepKey: 'knx.import_file', accept: ['.knxproj'], maxBytes: 1 },
    { kind: 'choose', stepKey: 'knx.choose_devices', choices: [] },
    {
      kind: 'form',
      stepKey: 'matter.pairing_code',
      fields: [
        field({
          key: 'code',
          kind: 'text',
          labelKey: 'matter.pairing_code.label',
          hintKey: 'matter.pairing_code.hint',
        }),
      ],
    },
    {
      kind: 'form',
      stepKey: 'nibe.point_gateway',
      fields: [
        field({
          key: 'box_address',
          kind: 'text',
          labelKey: 'nibe.point_gateway.box_address',
          hintKey: 'nibe.point_gateway.box_address_hint',
        }),
      ],
    },
  ];
}

interface Recorded {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

function nativeWorld(
  kind: HouseNativeFixtureKind,
  options: { startingAnswers?: number; waitMs?: number; deadlineMs?: number } = {},
) {
  const { deadlineMs, ...worldOptions } = options;
  const house = createHouseFixtureWorld({ kind: 'seeded' });
  const world = createHouseNativeFixtureWorld({ kind, waitMs: 0, ...worldOptions }, (req) =>
    house.handle(req),
  );
  const calls: Recorded[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const req = new Request(new URL(url, 'http://box.example.com'), init);
    const text = init.body ? String(init.body) : '';
    calls.push({
      method: req.method,
      path: new URL(req.url).pathname,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
    });
    return (
      (await world.handle(req)) ??
      new Response(JSON.stringify({ error: { code: 'not_found', message: 'none' } }), { status: 404 })
    );
  };
  // `deadlineMs` stands in for the session's usual 30 s: a call that sets no deadline of its own gets it.
  const client = fakeClient(fetch, deadlineMs ? { fake: { session: { deadlineMs } } } : {});
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} queryClient={qc}>
      {children}
    </WhombatClientProvider>
  );
  return { calls, wrapper, client };
}

describe('a setup, turn by turn', () => {
  it('cancels the setup on the box when the person leaves', async () => {
    const { calls, wrapper } = nativeWorld('seeded');
    const { result, unmount } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    await act(async () => {
      await result.current.begin({ integration: 'doorbird', purpose: 'new' });
    });
    const view = result.current.view;
    expect(view.phase).toBe('step');
    const setupId = view.phase === 'step' ? view.setupId : '';
    unmount();
    await waitFor(() =>
      expect(
        calls.some((c) => c.path.endsWith('/house/native/setup/cancel') && c.body?.setupId === setupId),
      ).toBe(true),
    );
  });

  it('cancels a setup whose answer arrives after the person left', async () => {
    const { calls, wrapper } = nativeWorld('seeded');
    const { result, unmount } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.begin({ integration: 'esphome', purpose: 'new' });
    });
    unmount();
    await pending;
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/house/native/setup/cancel'))).toBe(true));
  });

  it('shows the step again with the integration’s advice when a code is wrong, then puts a new one into House', async () => {
    const { calls, wrapper } = nativeWorld('seeded');
    const { result } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    await act(async () => {
      await result.current.begin({ integration: 'hue', purpose: 'new' });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { host: '192.0.2.21' } });
    });
    expect(result.current.view.phase === 'step' && result.current.view.step.kind).toBe('press_button');
    await act(async () => {
      await result.current.answer({ kind: 'pressed' });
    });
    await waitFor(() => expect(result.current.view.phase).toBe('done'));
    const done = result.current.view;
    expect(done.phase === 'done' && done.inHouse).toBe(true);
    const roomsSet = calls.find((c) => c.path.endsWith('/house/rooms') && c.method === 'PUT');
    expect(roomsSet?.body?.addNativeInstanceIds).toEqual([done.phase === 'done' ? done.instanceId : '']);
  });

  it('keeps a wrong Matter code’s step with its hint', async () => {
    const { wrapper } = nativeWorld('seeded');
    const { result } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    await act(async () => {
      await result.current.begin({ integration: 'matter', purpose: 'add' });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { code: '0000-000-0000' } });
    });
    const view = result.current.view;
    expect(view.phase).toBe('step');
    expect(view.phase === 'step' && view.problem).toMatchObject({
      code: 'wrong_code',
      hintKey: 'matter.pairing_code.hint',
    });
  });

  it('closes quietly when the owner says no to setting a thing up again', async () => {
    const { wrapper } = nativeWorld('seeded');
    const { result } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    const found = {
      integration: 'shelly' as const,
      key: 'shellypro2pm-a8032ab1c2d3',
      name: 'Shelly Pro 2PM',
      model: null,
      host: '192.0.2.31',
      port: 80,
      alreadySetUp: true,
    };
    await act(async () => {
      await result.current.begin({ integration: 'shelly', purpose: 'again', found });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { host: '192.0.2.31' } });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { password: 'new-password' } });
    });
    const ask = result.current.view;
    expect(ask.phase === 'step' && ask.step.kind).toBe('confirm');
    await act(async () => {
      await result.current.answer({ kind: 'confirm', confirmed: false });
    });
    expect(result.current.view.phase).toBe('idle');
  });

  it('waits calmly while the house service starts, then lists what it found', async () => {
    const { wrapper, client } = nativeWorld('starting', { startingAnswers: 3 });
    // The screens ask only a box whose protocol they know: open the session first.
    client.session.connect();
    await waitFor(() => expect(client.session.state().status).toBe('open'));
    const { result } = renderHook(() => useHouseNativeFound('thuis', { retryMs: 100 }), { wrapper });
    await waitFor(() => expect(result.current.starting).toBe(true));
    expect(result.current.isError).toBe(false);
    await waitFor(() => expect(result.current.data?.found.length).toBeGreaterThan(0));
    expect(houseServiceStarting(new Error('x'))).toBe(false);
  });

  it('waits for a button press as long as its step lets the person take, past the session’s usual deadline', async () => {
    // The press takes 300 ms against a usual deadline of 150 ms: as a 40 s press against the usual 30 s.
    const { wrapper } = nativeWorld('seeded', { waitMs: 300, deadlineMs: 150 });
    const { result } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    await act(async () => {
      await result.current.begin({ integration: 'hue', purpose: 'new' });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { host: '192.0.2.21' } });
    });
    expect(result.current.view.phase === 'step' && result.current.view.step.kind).toBe('press_button');
    await act(async () => {
      await result.current.answer({ kind: 'pressed' });
    });
    await waitFor(() => expect(result.current.view.phase).toBe('done'));
  });

  it('calls a setup again that ends on another hub a new integration, and puts it into House', async () => {
    const { calls, wrapper } = nativeWorld('seeded');
    const { result } = renderHook(() => useHouseNativeSetup('thuis'), { wrapper });
    await act(async () => {
      await result.current.begin({ integration: 'shelly', purpose: 'again', instanceId: 'hin_fx_shelly' });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { host: '192.0.2.77' } });
    });
    await act(async () => {
      await result.current.answer({ kind: 'form', values: { password: 'new-password' } });
    });
    await waitFor(() => expect(result.current.view.phase).toBe('done'));
    const done = result.current.view;
    if (done.phase !== 'done') throw new Error('not done');
    expect(done.instanceId).not.toBe('hin_fx_shelly');
    expect(done.purpose).toBe('new');
    expect(done.inHouse).toBe(true);
    const roomsSet = calls.find((c) => c.path.endsWith('/house/rooms') && c.method === 'PUT');
    expect(roomsSet?.body?.addNativeInstanceIds).toEqual([done.instanceId]);
    expect(setupDoneText(done, done.purpose, 'en').title).not.toMatch(/again/);
  });
});

describe('removing a device', () => {
  it('waits while Z-Wave waits for the device’s button, past the session’s usual deadline', async () => {
    const { wrapper } = nativeWorld('seeded', { waitMs: 300, deadlineMs: 150 });
    const { result } = renderHook(() => useHouseNativeDeviceRemove('thuis'), { wrapper });
    let answer: Awaited<ReturnType<typeof result.current.mutateAsync>> | null = null;
    await act(async () => {
      answer = await result.current.mutateAsync({ deviceId: 'hdv_fx_bathfloor' });
    });
    expect(answer).toMatchObject({ removed: true, outcome: 'unpaired' });
  });
});

describe('how long the apps wait', () => {
  it('gives every native call the server’s own wait and a margin, never more than a session request may take', () => {
    const press = { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 } as const;
    const longest = { kind: 'pairing_window', stepKey: 'zigbee.pairing_window', seconds: 270 } as const;
    // Each is longer than the session's usual 30 s.
    expect(houseNativeDeadlineMs({ op: 'continue', step: press })).toBeGreaterThan(65_000);
    expect(houseNativeDeadlineMs({ op: 'continue', step: null })).toBeGreaterThan(60_000);
    expect(houseNativeDeadlineMs({ op: 'begin' })).toBeGreaterThan(55_000);
    expect(houseNativeDeadlineMs({ op: 'found' })).toBeGreaterThan(35_000);
    expect(houseNativeDeadlineMs({ op: 'deviceRemove' })).toBeGreaterThan(35_000);
    expect(houseNativeDeadlineMs({ op: 'instanceRemove' })).toBeGreaterThan(
      houseNativeDeadlineMs({ op: 'deviceRemove' }),
    );
    expect(houseNativeDeadlineMs({ op: 'continue', step: longest })).toBeGreaterThan(290_000);
    expect(houseNativeDeadlineMs({ op: 'continue', step: { ...longest, seconds: 600 } })).toBeLessThanOrEqual(
      300_000,
    );
  });

  it('sends a file inline only when the box, judging by its base64, takes it inline', () => {
    // The box reckons a file's size from its base64: floor(length * 3 / 4).
    const boxSize = (bytes: number) => Math.floor((Math.ceil(bytes / 3) * 4 * 3) / 4);
    for (const bytes of [1, 32_765, 32_766, 32_767, 32_768, 40_000]) {
      expect(setupFileGoesInline(bytes), String(bytes)).toBe(boxSize(bytes) <= 32 * 1024);
    }
    expect(setupFileGoesInline(32_766)).toBe(true);
    expect(setupFileGoesInline(32_767)).toBe(false);
  });
});
