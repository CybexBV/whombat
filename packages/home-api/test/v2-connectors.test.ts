/**
 * Home API 2.9: device connectors and the builder (`connectors.ts`, `builder.ts`, HOM-225…HOM-233): the calls and who
 * may make them, the new device, source and discovery shapes, what an asker below 2.9 hears, and that nothing a person
 * sees names Home Assistant (HOM-231).
 */
import { describe, expect, it } from 'vitest';
import {
  BUILD_READY,
  BUILDER_STATUS,
  CALL_EXAMPLES,
  CONNECTOR_CALL_EXAMPLES,
  CONNECTOR_DEVICE_ROW,
  CONNECTOR_LIVE_EXAMPLES,
  CONNECTOR_MORE,
  CONNECTOR_OLDER_CALLS,
  CONNECTOR_SOURCE,
  DISCOVERED_2_9,
} from '../src/v2/examples.js';
import {
  ACTION_PERMISSIONS,
  answerForMinor,
  askerRefusal,
  Build,
  BuilderAi,
  BuilderSignin,
  BuilderStatus,
  ConnectorId,
  ConnectorSetup,
  DeviceRow,
  DiscoveredDevice,
  DiscoveryAddManualInput,
  deviceNotFoundForMinor,
  HOME_API,
  HOME_BUILD_CANCEL_MINOR,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CONNECTORS_MINOR,
  HomeError,
  HomeLiveMessage,
  liveForMinor,
  MAKERS_BEFORE_2_9,
  readCall,
  Source,
} from '../src/v2/index.js';

const CONNECTOR_CALLS = [
  'connectors',
  'connectors.install',
  'connectors.setup.step',
  'connectors.build.start',
  'connectors.build.cancel',
  'connectors.enable',
  'connectors.permission.set',
  'connectors.remove',
  'connectors.share.preview',
  'connectors.share.send',
  'builder.status',
  'builder.learning.set',
  'builder.signin.start',
  'builder.signin.submit',
  'builder.signin.status',
  'builder.signin.cancel',
  'builder.signout',
] as const;

const OWNER_ONLY = new Set<string>([
  'connectors.share.preview',
  'connectors.share.send',
  'builder.learning.set',
  'builder.signin.start',
  'builder.signin.submit',
  'builder.signin.status',
  'builder.signin.cancel',
  'builder.signout',
]);

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

function keys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keys);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]);
  return [];
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

/** HOM-231's lint, over every word a person may see. */
const NAMES_HOME_ASSISTANT = [
  /home[\s-]?assistant/i,
  /homeassistant/i,
  /\bhass\b/i,
  /\bHA\b/i,
  /config entry/i,
  /integration/i,
];

describe('Home API 2.9: device connectors and the builder', () => {
  it('refuses single-device reads and edits below the device’s first minor', () => {
    for (const minor of [0, 7, 8]) {
      expect(deviceNotFoundForMinor('connector', minor)).toEqual({ code: 'not_found', what: 'device' });
    }
    expect(deviceNotFoundForMinor('connector', 9)).toBeNull();
  });

  it('only tells apps from 2.11 whether the person can cancel this build', () => {
    const status = BuilderStatus.parse({ ...BUILDER_STATUS, canCancel: true });
    for (const call of ['builder.status', 'builder.learning.set', 'builder.signout'] as const) {
      expect(answerForMinor(call, status, HOME_BUILD_CANCEL_MINOR).canCancel).toBe(true);
      expect(answerForMinor(call, status, HOME_BUILD_CANCEL_MINOR - 1)).not.toHaveProperty('canCancel');
    }
  });

  it('reports an unverified Claude client only to apps that understand the reason', () => {
    const problem = 'client_unverified';
    const signin = BuilderSignin.parse({
      ...CONNECTOR_CALL_EXAMPLES['builder.signin.start'].output,
      state: 'failed',
      problem,
    });
    const build = Build.parse({ ...BUILDER_STATUS.build, state: 'failed', problem });
    const status = BuilderStatus.parse({ ...BUILDER_STATUS, build, canCancel: false });
    const live = HomeLiveMessage.parse({ ...CONNECTOR_LIVE_EXAMPLES.connector_build, problem });
    for (const minor of [9, 10, 11, 12]) {
      const expected = minor < 12 ? 'ai_unavailable' : problem;
      expect(answerForMinor('builder.signin.start', signin, minor).problem).toBe(
        minor < 12 ? 'unreachable' : problem,
      );
      expect(answerForMinor('connectors.build.start', build, minor).problem).toBe(expected);
      expect(answerForMinor('builder.status', status, minor).build?.problem).toBe(expected);
      expect(liveForMinor(live, minor)).toMatchObject({ problem: expected });
    }
  });

  it('brings the connectors and builder calls at minor 9', () => {
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_CONNECTORS_MINOR);
    expect(HOME_CONNECTORS_MINOR).toBe(9);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_CONNECTORS_MINOR).sort()).toEqual(
      [...CONNECTOR_CALLS].sort(),
    );
  });

  it('keeps connectors to owners and admins, and sharing and the builder’s switch and sign-in to the owner', () => {
    for (const name of CONNECTOR_CALLS) {
      const spec = HOME_CALLS[name];
      expect(spec.answeredBy, name).toBe('home_box');
      expect(spec.agents, name).toBe(false);
      expect(spec.screens, name).toBe(false);
      const need = OWNER_ONLY.has(name) ? 'owner' : 'admin';
      expect(askerRefusal(name, person('member')), name).toEqual({ code: 'not_allowed', need });
      // The roles test checks the owner and admin for every owner-only call.
      if (need === 'admin') {
        expect(askerRefusal(name, person('admin')), name).toBeNull();
        expect(askerRefusal(name, person('owner')), name).toBeNull();
      }
    }
  });

  it('is unknown to an asker or a Home box below 2.9', () => {
    const older = HOME_CONNECTORS_MINOR - 1;
    for (const name of CONNECTOR_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, older, HOME_CONNECTORS_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_CONNECTORS_MINOR, older).ok, name).toBe(false);
      expect(readCall('home_box', name, input, HOME_CONNECTORS_MINOR, HOME_CONNECTORS_MINOR).ok, name).toBe(
        true,
      );
    }
  });

  it('reads a connector’s device, its source with each action’s permission, and what Home can do with a found one', () => {
    expect(DeviceRow.parse(CONNECTOR_DEVICE_ROW).connector?.id).toBe('c-airgradient-one');
    const source = Source.parse(CONNECTOR_SOURCE);
    expect(source.via).toBe('connector');
    expect(ACTION_PERMISSIONS).toEqual(['off', 'ask', 'allowed']);
    for (const item of Object.values(DISCOVERED_2_9))
      expect(DiscoveredDevice.parse(item).support).toBeDefined();
    expect(DiscoveredDevice.parse(DISCOVERED_2_9.airGradient).support).toBe('can_learn');
    expect(Source.safeParse({ ...CONNECTOR_SOURCE, connector: 'airgradient' }).success).toBe(false);
    expect(Source.safeParse({ ...CONNECTOR_SOURCE, sends: { actions: [] } }).success).toBe(false);
    expect(
      Source.safeParse({
        ...CONNECTOR_SOURCE,
        sends: {
          actions: [{ value: 'living-room-air.display', action: 'display_brightness', permission: 'always' }],
        },
      }).success,
    ).toBe(false);
  });

  it('keeps connector ids Home’s own', () => {
    for (const ok of ['c-airgradient-one', 'c-wled', 'c-homewizard', 'c-p1'])
      expect(ConnectorId.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      'airgradient',
      'c-',
      'c-Upper',
      'c-trailing-',
      'hass-airgradient',
      `c-${'a'.repeat(49)}`,
    ]) {
      expect(ConnectorId.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('reads the other answers a build, a setup and a sign-in can give', () => {
    expect(Build.parse(CONNECTOR_MORE.buildFailed).problem).toBe('needs_vendor_account');
    expect(Build.parse(BUILD_READY).result?.leftOut.length).toBeGreaterThan(0);
    expect(ConnectorSetup.parse(CONNECTOR_MORE.setupFailed).state).toBe('failed');
    expect(BuilderSignin.parse(CONNECTOR_MORE.signinKey).url).toBeNull();
    expect(BuilderSignin.parse(CONNECTOR_MORE.signinFailed).problem).toBe('extra_usage_only');
    expect(BuilderAi.parse(CONNECTOR_MORE.aiExpired).state).toBe('expired');
    expect(BuilderStatus.parse(BUILDER_STATUS).cannot).toBe('build_running');
    expect(HomeError.safeParse({ code: 'connector', problem: 'no_room' }).success).toBe(true);
    for (const what of ['connector', 'build', 'setup', 'signin']) {
      expect(HomeError.safeParse({ code: 'not_found', what }).success, what).toBe(true);
    }
  });

  it('never adds a connector’s device by hand', () => {
    expect(DiscoveryAddManualInput.safeParse({ maker: 'connector', address: '10.100.20.71' }).success).toBe(
      false,
    );
    expect(DiscoveryAddManualInput.safeParse({ maker: 'homewizard', address: '10.100.20.60' }).success).toBe(
      true,
    );
  });

  it('tells an asker below 2.9 nothing of connectors', () => {
    const older = HOME_CONNECTORS_MINOR - 1;
    for (const [name, { output }] of Object.entries(CONNECTOR_OLDER_CALLS)) {
      expect(answerForMinor(name as never, output as never, HOME_CONNECTORS_MINOR)).toEqual(output);
      const heard = answerForMinor(name as never, output as never, older) as unknown;
      expect(keys(heard), name).not.toContain('connector');
      expect(keys(heard), name).not.toContain('support');
      expect(strings(heard), name).not.toContain('connector');
      expect(
        HOME_CALLS[name as keyof typeof CONNECTOR_OLDER_CALLS].output.safeParse(heard).success,
        name,
      ).toBe(true);
    }
    const devices = answerForMinor('devices', CONNECTOR_OLDER_CALLS.devices.output as never, older);
    expect(devices.rows).toEqual([]);
    expect(
      devices.counts.makers.every((m) => (MAKERS_BEFORE_2_9 as readonly string[]).includes(m.maker)),
    ).toBe(true);
    const discovery = answerForMinor('discovery', CONNECTOR_OLDER_CALLS.discovery.output as never, older);
    expect(discovery.items.map((i) => i.id)).toEqual([DISCOVERED_2_9.airGradient.id]);
    expect(keys(discovery)).not.toContain('next');
    expect(
      answerForMinor('discovery', CONNECTOR_OLDER_CALLS.discovery.output as never, 7).items,
    ).toHaveLength(1);

    // A found device a connector already reads: `unsupported` with no maker below 2.9, as 2.8 parses it.
    const read = {
      ...CONNECTOR_OLDER_CALLS.discovery.output,
      items: [
        {
          ...DISCOVERED_2_9.airGradient,
          category: 'device',
          maker: 'connector',
          state: 'added',
          existingDevice: 'living-room-air',
        },
      ],
    };
    expect(HOME_CALLS.discovery.output.safeParse(read).success).toBe(true);
    for (const minor of [older, 7]) {
      const heard = answerForMinor('discovery', read as never, minor);
      expect(heard.items[0], String(minor)).toMatchObject({ maker: null, category: 'unsupported' });
      expect(HOME_CALLS.discovery.output.safeParse(heard).success).toBe(true);
    }
  });

  it('sends 2.9’s live messages only to an asker at 2.9', () => {
    for (const message of Object.values(CONNECTOR_LIVE_EXAMPLES)) {
      const parsed = HomeLiveMessage.parse(message);
      expect(liveForMinor(parsed, HOME_CONNECTORS_MINOR)).toEqual(parsed);
      expect(liveForMinor(parsed, HOME_CONNECTORS_MINOR - 1)).toBeNull();
    }
    expect(liveForMinor({ kind: 'changed', what: ['connectors', 'builder'] }, 8)).toBeNull();
    expect(liveForMinor({ kind: 'changed', what: ['devices', 'connectors'] }, 8)).toEqual({
      kind: 'changed',
      what: ['devices'],
    });
  });

  it('names Home Assistant nowhere a person sees it (HOM-231)', () => {
    const seen = strings([CONNECTOR_CALL_EXAMPLES, CONNECTOR_LIVE_EXAMPLES, CONNECTOR_MORE, DISCOVERED_2_9]);
    expect(seen.length).toBeGreaterThan(50);
    for (const text of seen) {
      for (const pattern of NAMES_HOME_ASSISTANT) expect(pattern.test(text), text).toBe(false);
    }
  });
});
