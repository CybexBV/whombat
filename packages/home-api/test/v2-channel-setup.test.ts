import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  CHANNEL_EXAMPLES,
  CHANNEL_REFS,
  CHANNEL_ROWS,
  CHANNEL_SETUP_REFUSED,
  CHANNEL_TIES,
  PUSH_EXAMPLES,
  PUSH_REFS,
  PUSH_SUMMARY,
  SETUP_TOKENS,
} from '../src/v2/examples.js';
import {
  APPROVALS_PAGE_MAX,
  APPROVALS_PAGE_MIN,
  answerForMinor,
  askerRefusal,
  CHANNEL_REFUSALS,
  CHANNEL_SETUP_FRESH_SECONDS,
  CHANNEL_SETUP_ROUTES,
  CHANNELS_PAGE_MAX,
  CHANNELS_PAGE_MIN,
  ChannelApproval,
  ChannelRow,
  channelRouteRank,
  channelSetupRouteAllowed,
  channelWrites,
  DeviceChannelsInput,
  DeviceChannelsOutput,
  deviceChannelsView,
  ESPHOME_NODE_ENTITIES_MAX,
  ESPHOME_NODES_MAX,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CHANNEL_SETUP_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HOME_MIGRATION_LEDGER_MINOR,
  type HomeCallName,
  type HomeRoute,
  homeAnswerOutput,
  homeJsonBytes,
  PUSH_CHANGE_MAX,
  PUSH_FAMILY_ENDPOINTS_MAX,
  PUSH_PAGE_MAX,
  PUSH_PAGE_MIN,
  PUSH_REFUSALS,
  type PushCandidate,
  PushCandidate as PushCandidateSchema,
  PushEndpointRow,
  type PushPreviewInput,
  PushSetupInput,
  PushSetupOutput,
  pushCapacityAfter,
  pushCapacityFits,
  pushPreviewCheck,
  pushSetupView,
  readCall,
  SETUP_CONFIRM_SECONDS,
  setupConfirmCheck,
  setupConfirmInput,
  TIE_CLAIMANTS_MAX,
  TIES_PAGE_MAX,
  TIES_PAGE_MIN,
  WriterTie,
  type WriterTie as WriterTieType,
  writerPreviewCheck,
} from '../src/v2/index.js';

const CHANNELS = 'devices.channels';
const PUSH = 'push.setup';
const CALLS = [CHANNELS, PUSH] as const;
const NOW = Date.parse('2026-12-17T10:00:30+01:00');
const before = HOME_CHANNEL_SETUP_MINOR - 1;
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const owner = { role: 'owner', route: 'home_network', connected: true } as const;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** A made-up reference of the Home box's own kind, distinct for each `i` below 1024. */
const ref = (prefix: string, i: number) => `${prefix}_${'a'.repeat(14)}${BASE32[i >> 5]}${BASE32[i & 31]}`;

const channelInputs = Object.values(CHANNEL_EXAMPLES).map((e) => e.input);
const pushInputs = Object.values(PUSH_EXAMPLES).map((e) => e.input);
const inputs: { call: HomeCallName; input: unknown }[] = [
  ...channelInputs.map((input) => ({ call: CHANNELS as HomeCallName, input })),
  ...pushInputs.map((input) => ({ call: PUSH as HomeCallName, input })),
];
const json = JSON.stringify({ CHANNEL_EXAMPLES, PUSH_EXAMPLES });

describe('Home API 2.25: channel review and local push setup', () => {
  it('is 2.25, after the ledger, and brings exactly two calls', () => {
    expect(HOME_CHANNEL_SETUP_MINOR).toBe(HOME_MIGRATION_LEDGER_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_CHANNEL_SETUP_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_CHANNEL_SETUP_MINOR).sort()).toEqual([
      ...CALLS,
    ]);
    expect(CALL_EXAMPLES[CHANNELS]).toBe(CHANNEL_EXAMPLES.summary);
    expect(CALL_EXAMPLES[PUSH]).toBe(PUSH_EXAMPLES.summary);
  });

  it('is unknown to an older app or an older Home box, and to a Whombat', () => {
    for (const { call, input } of inputs) {
      expect(readCall('home_box', call, input, before, HOME_CHANNEL_SETUP_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call },
      });
      expect(readCall('home_box', call, input, HOME_CHANNEL_SETUP_MINOR, before).ok).toBe(false);
      expect(readCall('whombat', call, input, HOME_CHANNEL_SETUP_MINOR, HOME_CHANNEL_SETUP_MINOR).ok).toBe(
        false,
      );
      expect(readCall('home_box', call, input, HOME_CHANNEL_SETUP_MINOR, HOME_CHANNEL_SETUP_MINOR).ok).toBe(
        true,
      );
    }
  });

  it('changes no older call’s answer: an app at 2.24 hears exactly what it did', () => {
    for (const name of HOME_CALL_NAMES) {
      if (HOME_CALLS[name].since >= HOME_CHANNEL_SETUP_MINOR) continue;
      const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      expect(answerForMinor(name, output, HOME_CHANNEL_SETUP_MINOR), name).toEqual(
        answerForMinor(name, output, before),
      );
    }
  });

  it('is the owner’s alone, reads too, and never a shared screen’s or an assistant’s', () => {
    for (const call of CALLS) {
      const spec = HOME_CALLS[call];
      expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'owner', screens: false, agents: false });
      expect(spec.changes).toBe('devices');
      expect('needFor' in spec).toBe(false);
    }
    for (const { call, input } of inputs) {
      expect(askerRefusal(call, person('owner'), input)).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(call, person(role), input)).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
  });

  it('comes only by the home network or the box’s own Link, never a Whombat’s relay', () => {
    expect([...CHANNEL_SETUP_ROUTES]).toEqual(['home_network', 'own_link']);
    expect(channelSetupRouteAllowed('home_network')).toBe(true);
    expect(channelSetupRouteAllowed('own_link')).toBe(true);
    expect(channelSetupRouteAllowed('whombat')).toBe(false);
    expect(CHANNEL_REFUSALS).toContain('route');
    expect(PUSH_REFUSALS).toContain('route');
  });

  it('reads every example, and each answer fits its call', () => {
    for (const { input, output } of Object.values(CHANNEL_EXAMPLES)) {
      expect(DeviceChannelsInput.safeParse(input).success, JSON.stringify(input)).toBe(true);
      const read = DeviceChannelsOutput.safeParse(output);
      expect(read.success, read.error?.message).toBe(true);
    }
    for (const { input, output } of Object.values(PUSH_EXAMPLES)) {
      expect(PushSetupInput.safeParse(input).success, JSON.stringify(input)).toBe(true);
      const read = PushSetupOutput.safeParse(output);
      expect(read.success, read.error?.message).toBe(true);
    }
  });

  it('refuses inputs that would carry an address, a topic, a path, a key or a hardware id', () => {
    expect(CHANNEL_SETUP_REFUSED.length).toBeGreaterThanOrEqual(10);
    for (const { call, input } of CHANNEL_SETUP_REFUSED) {
      const read = readCall('home_box', call, input, HOME_CHANNEL_SETUP_MINOR, HOME_CHANNEL_SETUP_MINOR);
      expect(read.ok, JSON.stringify(input)).toBe(false);
      if (!read.ok) expect(read.error.code).toBe('invalid_input');
    }
  });

  it('carries no address, topic, path, key or hardware id in any example', () => {
    expect(json).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/); // IPv4
    expect(json).not.toMatch(/\b[0-9a-f]{2}(?::[0-9a-f]{2}){5,7}\b/i); // MAC or EUI-64
    expect(json).not.toMatch(/0x[0-9a-f]{8,}/i); // radio address
    expect(json).not.toMatch(/[A-Za-z0-9+/]{43}=/); // a 32-byte key in base64
    expect(json).not.toMatch(/"\/|[a-z0-9_]\/[a-z0-9_]/i); // a path or topic
    expect(json).not.toMatch(/topic|password|socket|unique_?id|object_?id|ieee|mac"/i);
    // Every output schema refuses a stray field instead of passing it on.
    const leaked = { ...CHANNEL_ROWS.kitchenWrites, address: 'kitchen-node.local' };
    expect(ChannelRow.safeParse(leaked).success).toBe(false);
    const endpoint = PUSH_EXAMPLES.endpoints.output.endpoints[0];
    expect(PushEndpointRow.safeParse({ ...endpoint, topic: 'garden' }).success).toBe(false);
  });

  it('keeps pages within bounds: never more than the most, and the fewest fit one message at their largest', () => {
    for (const [action, most] of [
      ['channels', CHANNELS_PAGE_MAX],
      ['ties', TIES_PAGE_MAX],
      ['approvals', APPROVALS_PAGE_MAX],
    ] as const) {
      expect(DeviceChannelsInput.safeParse({ action, limit: most + 1 }).success).toBe(false);
      expect(DeviceChannelsInput.safeParse({ action, limit: 0 }).success).toBe(false);
      expect(DeviceChannelsInput.parse({ action })).toMatchObject({ limit: most });
    }
    for (const action of ['nodes', 'keys', 'candidates', 'endpoints'] as const) {
      expect(PushSetupInput.safeParse({ action, limit: PUSH_PAGE_MAX + 1 }).success).toBe(false);
      expect(PushSetupInput.parse({ action })).toMatchObject({ limit: PUSH_PAGE_MAX });
    }
    const long = 'ー'.repeat(80);
    const word = (i: number) => `w${String(i).padStart(2, '0')}${'x'.repeat(37)}`;
    const device = (i: number) => `d${String(i).padStart(4, '0')}${'x'.repeat(59)}`;
    const value = (i: number) => `${device(i)}.${'v'.repeat(40)}`;
    const row = (i: number) => ({
      ...CHANNEL_ROWS.landingTie,
      value: value(i),
      device: device(i),
      name: long,
      room: 'r'.repeat(64),
      identity: { ...CHANNEL_ROWS.landingTie.identity, gang: { number: 64, of: 64 } },
      terms: {
        ...CHANNEL_ROWS.landingTie.terms,
        valueType: 'state',
        states: Array.from({ length: 16 }, (_, j) => word(j)),
        range: { min: -1_000_000.123456, max: 1_000_000.123456 },
        step: 0.000001,
      },
      writer: { state: 'not_chosen', tie: ref('pt', i), writer: device(i + 1) },
      rules: 1_000_000,
      held: 1_000_000,
    });
    const rows = Array.from({ length: CHANNELS_PAGE_MIN }, (_, i) => row(i));
    const page = { status: 'channels', revision: 1_000_000_000, rows, next: 'x'.repeat(64) };
    expect(DeviceChannelsOutput.safeParse(page).success).toBe(true);
    expect(homeJsonBytes(page)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    const tooMany = { ...page, rows: Array.from({ length: CHANNELS_PAGE_MAX + 1 }, (_, i) => row(i)) };
    expect(DeviceChannelsOutput.safeParse(tooMany).success).toBe(false);

    const claimant = (i: number) => ({
      device: device(i),
      name: long,
      room: 'r'.repeat(64),
      protocol: 'connector',
      values: 64,
      availability: 'unavailable',
    });
    const tie = (i: number) => ({
      tie: ref('pt', i),
      scope: 'radio',
      state: 'chosen',
      lapsed: false,
      claimants: Array.from({ length: TIE_CLAIMANTS_MAX }, (_, j) => claimant(i * 8 + j)),
      values: 1_000_000,
      rules: 1_000_000,
      chosen: { device: device(i * 8), by: long, at: '2026-12-17T10:00:00.000+01:00' },
    });
    const ties = {
      status: 'ties',
      revision: 1,
      ties: Array.from({ length: TIES_PAGE_MIN }, (_, i) => tie(i)),
      next: null,
    };
    expect(DeviceChannelsOutput.safeParse(ties).success).toBe(true);
    // One more of the largest doesn't fit one message: the Home box stops before it and says `next`.
    const more = { ...ties, ties: Array.from({ length: TIES_PAGE_MAX }, (_, i) => tie(i)) };
    expect(DeviceChannelsOutput.safeParse(more).success).toBe(false);

    const approval = (i: number) => ({
      rule: ref('hr', i),
      name: long,
      values: Array.from({ length: 16 }, (_, j) => ({
        value: value(j),
        scene: ref('hs', j),
        why: 'writer_unconfirmed',
      })),
      valuesMore: 1_000_000,
      next: ['choose_writer', 'check_rule', 'reapprove'],
    });
    const approvals = {
      status: 'approvals',
      revision: 1,
      approvals: Array.from({ length: APPROVALS_PAGE_MIN }, (_, i) => approval(i)),
      next: null,
    };
    expect(DeviceChannelsOutput.safeParse(approvals).success).toBe(true);
    const moreApprovals = {
      ...approvals,
      approvals: Array.from({ length: APPROVALS_PAGE_MAX }, (_, i) => approval(i)),
    };
    expect(DeviceChannelsOutput.safeParse(moreApprovals).success).toBe(false);

    const candidate = (i: number): PushCandidate => ({
      ...PUSH_EXAMPLES.candidates.output.candidates[2],
      candidate: ref('pd', i),
      name: long,
      unsupported: [
        'abbreviated',
        'template',
        'optimistic',
        'retained',
        'light_schema',
        'wildcard',
        'off_delay',
        'unit',
      ],
      unsupportedMore: 1_000_000,
    });
    const candidates = {
      status: 'candidates',
      revision: 1,
      candidates: Array.from({ length: PUSH_PAGE_MIN }, (_, i) => candidate(i)),
      next: null,
    };
    expect(PushSetupOutput.safeParse(candidates).success).toBe(true);
    const endpoint = (i: number) => ({
      ...PUSH_EXAMPLES.endpoints.output.endpoints[1],
      endpoint: ref('pe', i),
      device: device(i),
      values: [`${device(i)}.on`, value(i)],
      name: long,
    });
    const endpoints = {
      status: 'endpoints',
      revision: 1,
      endpoints: Array.from({ length: PUSH_PAGE_MIN }, (_, i) => endpoint(i)),
      next: null,
    };
    expect(PushSetupOutput.safeParse(endpoints).success).toBe(true);
  });
});

describe('devices.channels: one writer per output', () => {
  const row = (changed: Record<string, unknown>) => ({ ...CHANNEL_ROWS.kitchenWrites, ...changed });

  it('never lets a guess, a channel that only reads or the device it isn’t write', () => {
    expect(ChannelRow.safeParse(row({})).success).toBe(true);
    const guess = { ...CHANNEL_ROWS.kitchenWrites.identity, match: 'inferred' };
    expect(ChannelRow.safeParse(row({ identity: guess })).success).toBe(false);
    expect(
      ChannelRow.safeParse(row({ identity: guess, writer: { state: 'read_only', why: 'inferred' } })).success,
    ).toBe(true);
    const reads = { ...CHANNEL_ROWS.kitchenWrites.terms, direction: 'read' };
    expect(ChannelRow.safeParse(row({ terms: reads })).success).toBe(false);
    expect(ChannelRow.safeParse(row({ value: 'hall-switch.on' })).success).toBe(false);
    expect(
      ChannelRow.safeParse(row({ writer: { state: 'secondary', writer: 'kitchen-dimmer' } })).success,
    ).toBe(false);
    expect(ChannelRow.safeParse(row({ held: 2, rules: 1 })).success).toBe(false);
    const noIdentity = { ...CHANNEL_ROWS.kitchenWrites.identity, output: null, radio: null };
    expect(
      ChannelRow.safeParse(
        row({ identity: noIdentity, writer: { state: 'tie', tie: CHANNEL_REFS.landingTie } }),
      ).success,
    ).toBe(false);
    expect(channelWrites({ state: 'chosen', tie: CHANNEL_REFS.hallTie })).toBe(true);
    for (const writer of [
      { state: 'tie', tie: CHANNEL_REFS.hallTie },
      { state: 'not_chosen', tie: CHANNEL_REFS.hallTie, writer: 'hall-switch' },
      { state: 'secondary', writer: 'porch-light' },
      { state: 'read_only', why: 'reads_only' },
    ] as const)
      expect(channelWrites(writer)).toBe(false);
  });

  it('ties only routes of equal rank, or records of one protocol over one output', () => {
    expect([channelRouteRank('zigbee'), channelRouteRank('hue'), channelRouteRank('matter')]).toEqual([
      1, 2, 3,
    ]);
    expect(channelRouteRank('mqtt')).toBe(channelRouteRank('connector'));
    expect(channelRouteRank('knx')).toBeNull();
    expect(WriterTie.safeParse(CHANNEL_TIES.landing).success).toBe(true);
    const claimants = CHANNEL_TIES.landing.claimants;
    const [first, second] = claimants;
    // A bridge's copy of a native radio is no tie: the native route writes.
    const bridged = {
      ...CHANNEL_TIES.landing,
      claimants: [
        { ...first, protocol: 'zigbee' },
        { ...second, protocol: 'hue' },
      ],
    };
    expect(WriterTie.safeParse(bridged).success).toBe(false);
    const pushPair = {
      ...CHANNEL_TIES.landing,
      claimants: [
        { ...first, protocol: 'mqtt' },
        { ...second, protocol: 'connector' },
      ],
    };
    expect(WriterTie.safeParse(pushPair).success).toBe(true);
    expect(WriterTie.safeParse({ ...pushPair, scope: 'output' }).success).toBe(false);
    const knx = {
      ...CHANNEL_TIES.hall,
      claimants: CHANNEL_TIES.hall.claimants.map((c) => ({ ...c, protocol: 'knx' })),
    };
    expect(WriterTie.safeParse(knx).success).toBe(false);
    expect(WriterTie.safeParse({ ...CHANNEL_TIES.landing, claimants: [first] }).success).toBe(false);
    expect(WriterTie.safeParse({ ...CHANNEL_TIES.landing, claimants: [first, first] }).success).toBe(false);
    const chosenElsewhere = {
      ...CHANNEL_TIES.hall,
      chosen: { ...CHANNEL_TIES.hall.chosen, device: 'porch-light' },
    };
    expect(WriterTie.safeParse(chosenElsewhere).success).toBe(false);
    expect(WriterTie.safeParse({ ...CHANNEL_TIES.hall, chosen: null }).success).toBe(false);
    expect(WriterTie.safeParse({ ...CHANNEL_TIES.hall, lapsed: true }).success).toBe(false);
    expect(WriterTie.safeParse({ ...CHANNEL_TIES.landing, lapsed: true }).success).toBe(true);
  });

  it('says in a preview what the choice does to every value, and never lets a rule run by itself', () => {
    const preview = CHANNEL_EXAMPLES.writerPreview.output;
    expect(preview.values.map((v) => v.after)).toEqual(['chosen', 'chosen', 'not_chosen', 'not_chosen']);
    const read = (changed: Record<string, unknown>) =>
      DeviceChannelsOutput.safeParse({ ...preview, ...changed });
    expect(read({}).success).toBe(true);
    const flipped = preview.values.map((v) => ({
      ...v,
      after: v.after === 'chosen' ? 'not_chosen' : 'chosen',
    }));
    expect(read({ values: flipped }).success).toBe(false);
    expect(read({ values: [] }).success).toBe(false);
    expect(read({ rules: [{ ...preview.rules[0], effect: 'runs' }] }).success).toBe(false);
    expect(read({ confirm: undefined }).success).toBe(false);
    const revoke = CHANNEL_EXAMPLES.revokePreview.output;
    expect(DeviceChannelsOutput.safeParse(revoke).success).toBe(true);
    const keepsWriting = revoke.values.map((v, i) => (i === 0 ? { ...v, after: 'chosen' } : v));
    expect(DeviceChannelsOutput.safeParse({ ...revoke, values: keepsWriting }).success).toBe(false);
    const held = revoke.rules.map((r) => ({ ...r, effect: 'held' }));
    expect(DeviceChannelsOutput.safeParse({ ...revoke, rules: held }).success).toBe(false);
    // After a confirmed choice the rule stays held: the summary still counts it.
    const saved = CHANNEL_EXAMPLES.writerConfirm.output;
    expect(saved.summary.held).toBe(CHANNEL_EXAMPLES.summary.output.summary.held);
    expect(saved.tie.state).toBe('chosen');
  });

  it('asks for the writer before re-approving a rule whose tie still waits', () => {
    const [waiting] = CHANNEL_EXAMPLES.approvals.output.approvals;
    expect(ChannelApproval.safeParse(waiting).success).toBe(true);
    expect(ChannelApproval.safeParse({ ...waiting, next: ['reapprove'] }).success).toBe(false);
    expect(ChannelApproval.safeParse({ ...waiting, next: ['reapprove', 'reapprove'] }).success).toBe(false);
    expect(ChannelApproval.safeParse({ ...waiting, values: [] }).success).toBe(false);
  });

  it('checks a writer preview in order, and changes nothing', () => {
    const input = CHANNEL_EXAMPLES.writerPreview.input;
    const box = { revision: input.revision, tie: WriterTie.parse(CHANNEL_TIES.landing) };
    expect(writerPreviewCheck(input, box)).toEqual({ do: 'preview' });
    expect(writerPreviewCheck(input, { ...box, revision: input.revision + 1 })).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(writerPreviewCheck(input, { ...box, tie: null })).toEqual({ do: 'refuse', why: 'unknown_ref' });
    expect(writerPreviewCheck({ ...input, tie: CHANNEL_REFS.hallTie }, box)).toEqual({
      do: 'refuse',
      why: 'unknown_ref',
    });
    const ranks = CHANNEL_TIES.landing.claimants.map((c, i) => ({ ...c, protocol: i ? 'hue' : 'zigbee' }));
    expect(
      writerPreviewCheck(input, { ...box, tie: { ...box.tie, claimants: ranks } as WriterTieType }),
    ).toEqual({
      do: 'refuse',
      why: 'not_a_tie',
    });
    const other = { ...input, choose: { kind: 'confirm', device: 'porch-light-hue' } } as const;
    expect(writerPreviewCheck(other, box)).toEqual({ do: 'refuse', why: 'not_claimant' });
    expect(writerPreviewCheck({ ...input, choose: { kind: 'revoke' } }, box)).toEqual({
      do: 'refuse',
      why: 'nothing_to_revoke',
    });
    const hall = { revision: input.revision, tie: WriterTie.parse(CHANNEL_TIES.hall) };
    const same = {
      ...input,
      tie: CHANNEL_REFS.hallTie,
      choose: { kind: 'confirm', device: 'hall-switch' },
    } as const;
    expect(writerPreviewCheck(same, hall)).toEqual({ do: 'refuse', why: 'same_writer' });
    const swap = { ...same, choose: { kind: 'confirm', device: 'hall-switch-old' } } as const;
    expect(writerPreviewCheck(swap, hall)).toEqual({ do: 'preview' });
    expect(writerPreviewCheck(CHANNEL_EXAMPLES.revokePreview.input, hall)).toEqual({ do: 'preview' });
  });

  it('checks a confirmation in order, so a token works once and a lost answer is safe to ask again', () => {
    const expires = NOW + SETUP_CONFIRM_SECONDS * 1000;
    const input = { confirm: SETUP_TOKENS.landing, request: 'rq_landing_writer_1' };
    const pending = { confirm: SETUP_TOKENS.landing, person: 'hp_mara', revision: 41, expires };
    const box = { now: NOW, revision: 41, person: 'hp_mara', pending, earlier: null };
    expect(setupConfirmCheck(input, box)).toEqual({ do: 'apply' });
    // The same request again, after the change moved the revision on and used the token up.
    expect(
      setupConfirmCheck(input, { ...box, revision: 42, pending: null, earlier: SETUP_TOKENS.landing }),
    ).toEqual({
      do: 'again',
    });
    expect(setupConfirmCheck(input, { ...box, earlier: SETUP_TOKENS.hallRevoke })).toEqual({
      do: 'refuse',
      why: 'request_reused',
    });
    // Another request replaying a used token, a token for someone else, a token never given.
    const replay = { ...input, request: 'rq_landing_writer_2' };
    expect(setupConfirmCheck(replay, { ...box, pending: null })).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(setupConfirmCheck(input, { ...box, person: 'hp_ines' })).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(setupConfirmCheck({ ...input, confirm: SETUP_TOKENS.pushAdd }, box)).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(setupConfirmCheck(input, { ...box, now: expires })).toEqual({ do: 'refuse', why: 'expired' });
    expect(setupConfirmCheck(input, { ...box, now: Number.NaN })).toEqual({ do: 'refuse', why: 'expired' });
    expect(setupConfirmCheck(input, { ...box, revision: 43 })).toEqual({ do: 'refuse', why: 'stale' });
  });
});

describe('push.setup: local MQTT and encrypted ESPHome', () => {
  const capacity = PUSH_SUMMARY.capacity;
  const mqtt = (endpoints: number) => ({ ...capacity, mqtt: { ...capacity.mqtt, endpoints } });
  const node = (entities: number) => ({
    node: PUSH_REFS.kitchenNode,
    entities,
    max: ESPHOME_NODE_ENTITIES_MAX,
  });

  it('keeps each family’s budget and each node’s apart, at, below and above each', () => {
    expect([PUSH_FAMILY_ENDPOINTS_MAX, ESPHOME_NODES_MAX, ESPHOME_NODE_ENTITIES_MAX]).toEqual([48, 32, 48]);
    expect(pushCapacityFits(mqtt(47))).toBe(true);
    expect(pushCapacityFits(mqtt(48))).toBe(true);
    expect(pushCapacityFits(mqtt(49))).toBe(false);
    // A full MQTT budget leaves ESPHome's whole.
    const full = mqtt(48);
    expect(pushCapacityFits({ ...full, esphome: { ...full.esphome, endpoints: 48 } })).toBe(true);
    expect(pushCapacityFits({ ...full, esphome: { ...full.esphome, endpoints: 49 } })).toBe(false);
    expect(pushCapacityFits({ ...capacity, esphome: { ...capacity.esphome, nodes: 32 } })).toBe(true);
    expect(pushCapacityFits({ ...capacity, esphome: { ...capacity.esphome, nodes: 33 } })).toBe(false);
    expect(pushCapacityFits(capacity, [node(47)])).toBe(true);
    expect(pushCapacityFits(capacity, [node(48)])).toBe(true);
    expect(pushCapacityFits(capacity, [node(49)])).toBe(false);

    const add = (n: number, family: 'mqtt' | 'esphome', at: string | null) =>
      Array.from({ length: n }, () => ({ family, node: at }));
    const at47 = pushCapacityAfter(mqtt(47), [], { add: add(1, 'mqtt', null), remove: [] });
    expect(at47.capacity.mqtt.endpoints).toBe(48);
    expect(at47.fits).toBe(true);
    const over = pushCapacityAfter(mqtt(47), [], { add: add(2, 'mqtt', null), remove: [] });
    expect(over.fits).toBe(false);
    // Removing one and adding two in the same change fits again.
    const swap = pushCapacityAfter(mqtt(47), [], { add: add(2, 'mqtt', null), remove: add(1, 'mqtt', null) });
    expect(swap).toMatchObject({ fits: true, capacity: { mqtt: { endpoints: 48 } } });
    // A node at its own budget refuses one more, though ESPHome's family budget has room.
    const nodeFull = pushCapacityAfter(capacity, [node(48)], {
      add: add(1, 'esphome', PUSH_REFS.kitchenNode),
      remove: [],
    });
    expect(nodeFull.fits).toBe(false);
    expect(nodeFull.nodes).toEqual([node(49)]);
    // A new node counts once, and a node with nothing left stops counting.
    const fresh = pushCapacityAfter(capacity, [], {
      add: add(2, 'esphome', PUSH_REFS.gardenNode),
      remove: [],
    });
    expect(fresh.capacity.esphome).toMatchObject({ endpoints: 4, nodes: 2 });
    const emptied = pushCapacityAfter(capacity, [node(2)], {
      add: [],
      remove: add(2, 'esphome', PUSH_REFS.kitchenNode),
    });
    expect(emptied.capacity.esphome).toMatchObject({ endpoints: 0, nodes: 0 });
  });

  it('answers a preview over a budget without a token, and only one that fits with one', () => {
    const fits = PUSH_EXAMPLES.addPreview.output;
    const over = PUSH_EXAMPLES.addOverBudget.output;
    expect(PushSetupOutput.safeParse(fits).success).toBe(true);
    expect(PushSetupOutput.safeParse(over).success).toBe(true);
    expect(over.confirm).toBeNull();
    // Whether it fits is worked out from the capacity, never claimed.
    expect(
      PushSetupOutput.safeParse({ ...over, fits: true, confirm: SETUP_TOKENS.pushAdd, expires: fits.expires })
        .success,
    ).toBe(false);
    expect(PushSetupOutput.safeParse({ ...fits, fits: false, confirm: null, expires: null }).success).toBe(
      false,
    );
    expect(PushSetupOutput.safeParse({ ...fits, confirm: null }).success).toBe(false);
    const nodeOver = { ...fits, nodes: [node(49)] };
    expect(PushSetupOutput.safeParse(nodeOver).success).toBe(false);
    expect(
      PushSetupOutput.safeParse({ ...nodeOver, fits: false, confirm: null, expires: null }).success,
    ).toBe(true);
    // What is set up always fits.
    expect(
      PushSetupOutput.safeParse({ status: 'summary', summary: { ...PUSH_SUMMARY, capacity: mqtt(49) } })
        .success,
    ).toBe(false);
  });

  it('adds only what was asked, read-only or at Ask me, never allowed', () => {
    const preview = PUSH_EXAMPLES.addPreview.output;
    const read = (changed: Record<string, unknown>) => PushSetupOutput.safeParse({ ...preview, ...changed });
    const allowed = preview.endpoints.map((e) => ({ ...e, write: 'allowed' }));
    expect(read({ endpoints: allowed }).success).toBe(false);
    const askAll = preview.endpoints.map((e) => ({ ...e, write: 'ask' }));
    expect(read({ endpoints: askAll }).success).toBe(false);
    expect(read({ endpoints: preview.endpoints.slice(0, 1) }).success).toBe(false);
    expect(read({ endpointsMore: 1 }).success).toBe(false);
    const rotate = PUSH_EXAMPLES.keyRotatePreview.output;
    const removed = rotate.endpoints.map((e) => ({ ...e, effect: 'remove' }));
    expect(PushSetupOutput.safeParse({ ...rotate, endpoints: removed }).success).toBe(false);
    const tooMany = Array.from({ length: PUSH_CHANGE_MAX + 1 }, (_, i) => ({
      candidate: ref('pd', i),
      write: false,
    }));
    expect(
      PushSetupInput.safeParse({
        action: 'preview',
        revision: 1,
        change: { kind: 'add', candidates: tooMany },
      }).success,
    ).toBe(false);
  });

  it('describes candidates exactly: their own family’s route, a sensor’s unit, and what Home can’t use', () => {
    const [ready, button, unsupported] = PUSH_EXAMPLES.candidates.output.candidates;
    const read = (c: Record<string, unknown>) => PushCandidateSchema.safeParse(c).success;
    expect(read(ready)).toBe(true);
    expect(read({ ...ready, node: PUSH_REFS.kitchenNode })).toBe(false);
    expect(read({ ...button, connection: PUSH_REFS.broker })).toBe(false);
    expect(read({ ...ready, type: 'sensor' })).toBe(false);
    expect(read({ ...button, canWrite: true })).toBe(false);
    expect(read(unsupported)).toBe(true);
    expect(read({ ...unsupported, unsupported: [] })).toBe(false);
    expect(read({ ...ready, unsupported: ['retained'] })).toBe(false);
    expect(read({ ...ready, fresh: { availability: 'stale', at: ready.fresh.at } })).toBe(false);
    expect(read({ ...ready, endpoint: PUSH_REFS.gardenSensorEndpoint })).toBe(false);
  });

  it('checks a preview in order, so an ambiguous, unsupported or stale candidate is never added', () => {
    const candidates = new Map(
      PUSH_EXAMPLES.candidates.output.candidates.map((c) => [c.candidate, PushCandidateSchema.parse(c)]),
    );
    const nodes = new Map(PUSH_EXAMPLES.nodes.output.nodes.map((n) => [n.node, n]));
    const keys = new Map(PUSH_EXAMPLES.keys.output.keys.map((k) => [k.key, k]));
    const endpoints = new Map(PUSH_EXAMPLES.endpoints.output.endpoints.map((e) => [e.endpoint, e]));
    const box = {
      revision: 17,
      candidate: (r: string) => candidates.get(r as never) ?? null,
      endpoint: (r: string) => endpoints.get(r as never) ?? null,
      node: (r: string) => nodes.get(r as never) ?? null,
      key: (r: string) => keys.get(r as never) ?? null,
      connection: (r: string) => PUSH_SUMMARY.connections.find((c) => c.connection === r) ?? null,
    } as Parameters<typeof pushPreviewCheck>[1];
    const add = (candidate: string, write = false): PushPreviewInput => ({
      action: 'preview',
      revision: 17,
      change: { kind: 'add', candidates: [{ candidate, write }] },
    });
    const addBoth = PushSetupInput.parse(PUSH_EXAMPLES.addPreview.input) as PushPreviewInput;
    expect(pushPreviewCheck(addBoth, box)).toEqual({ do: 'preview' });
    expect(pushPreviewCheck(addBoth, { ...box, revision: 18 })).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    const why = (input: PushPreviewInput) => {
      const out = pushPreviewCheck(input, box);
      return out.do === 'refuse' ? out.why : out.do;
    };
    expect(why(add(ref('pd', 900)))).toBe('unknown_ref');
    expect(why(add(PUSH_REFS.gardenTemp))).toBe('already_added');
    expect(why(add(PUSH_REFS.hallFan))).toBe('unsupported');
    expect(why(add(PUSH_REFS.kitchenButton, true))).toBe('unsupported');
    expect(why(add(PUSH_REFS.hallMotion))).toBe('ambiguous');
    expect(why(add(PUSH_REFS.porchBulb))).toBe('native_route');
    const stale = { ...candidates.get(PUSH_REFS.shedPlug as never), status: 'stale' } as PushCandidate;
    candidates.set(ref('pd', 901) as never, { ...stale, candidate: ref('pd', 901) });
    expect(why(add(ref('pd', 901)))).toBe('not_ready');
    // One refused candidate refuses the whole change: nothing is added and what is set up stays.
    const mixed: PushPreviewInput = {
      action: 'preview',
      revision: 17,
      change: {
        kind: 'add',
        candidates: [
          { candidate: PUSH_REFS.shedPlug, write: true },
          { candidate: PUSH_REFS.hallMotion, write: false },
        ],
      },
    };
    expect(why(mixed)).toBe('ambiguous');

    const key = (node: string, k: string): PushPreviewInput => ({
      action: 'preview',
      revision: 17,
      change: { kind: 'key.set', node, key: k },
    });
    expect(why(PushSetupInput.parse(PUSH_EXAMPLES.keyRotatePreview.input) as PushPreviewInput)).toBe(
      'preview',
    );
    expect(why(key(PUSH_REFS.kitchenNode, PUSH_REFS.kitchenKey))).toBe('same_key');
    expect(why(key(PUSH_REFS.gardenNode, PUSH_REFS.kitchenKey))).toBe('key_in_use');
    expect(why(key(PUSH_REFS.gardenNode, PUSH_REFS.kitchenKeyNext))).toBe('preview');
    expect(why(key(ref('pn', 9), PUSH_REFS.kitchenKeyNext))).toBe('unknown_ref');
    const revokeKey = (node: string): PushPreviewInput => ({
      action: 'preview',
      revision: 17,
      change: { kind: 'key.revoke', node },
    });
    expect(why(revokeKey(PUSH_REFS.kitchenNode))).toBe('preview');
    expect(why(revokeKey(PUSH_REFS.gardenNode))).toBe('nothing_to_revoke');
    expect(why(PushSetupInput.parse(PUSH_EXAMPLES.connectionRevokePreview.input) as PushPreviewInput)).toBe(
      'preview',
    );
    const remove: PushPreviewInput = {
      action: 'preview',
      revision: 17,
      change: { kind: 'remove', endpoints: [PUSH_REFS.kitchenTempEndpoint, ref('pe', 3)] },
    };
    expect(why(remove)).toBe('unknown_ref');
  });

  it('never counts a retained, stale or early message as a report', () => {
    const [garden] = PUSH_EXAMPLES.endpoints.output.endpoints;
    expect(garden.ignored.retained).toBe(1);
    const waiting = PUSH_EXAMPLES.endpoints.output.endpoints[2];
    expect(PushEndpointRow.safeParse({ ...waiting, status: 'live' }).success).toBe(false);
    expect(PushEndpointRow.safeParse({ ...garden, write: 'ask' }).success).toBe(false);
    expect(PushEndpointRow.safeParse({ ...garden, values: ['kitchen-dimmer.on'] }).success).toBe(false);
  });
});

describe('for the apps', () => {
  const summary = CHANNEL_EXAMPLES.summary.output;
  const checked = Date.parse(summary.summary.checked);

  it('shows nothing new below 2.25, and nothing to anyone but the owner on the household’s routes', () => {
    expect(deviceChannelsView(before, summary, NOW, owner)).toEqual({ view: 'older' });
    expect(pushSetupView(before, PUSH_EXAMPLES.summary.output, NOW, owner)).toEqual({ view: 'older' });
    for (const role of ['admin', 'member'] as const)
      expect(deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, summary, NOW, { ...owner, role })).toEqual({
        view: 'unavailable',
      });
    expect(
      deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, summary, NOW, { ...owner, route: 'whombat' as HomeRoute }),
    ).toEqual({ view: 'unavailable' });
    expect(deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, { status: 'summary' }, NOW, owner)).toEqual({
      view: 'unavailable',
    });
    expect(deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, summary, checked - 1, owner)).toEqual({
      view: 'unavailable',
    });
    expect(deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, PUSH_EXAMPLES.summary.output, NOW, owner)).toEqual({
      view: 'unavailable',
    });
  });

  it('offers the owner’s choices only while connected and current', () => {
    expect(deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, summary, NOW, owner)).toMatchObject({
      view: 'shown',
      current: true,
      choose: true,
    });
    expect(
      deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, CHANNEL_EXAMPLES.writerConfirm.output, NOW + 70_000, {
        ...owner,
        route: 'own_link',
      }),
    ).toMatchObject({ view: 'shown', choose: true });
    expect(
      deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, summary, NOW, { ...owner, connected: false }),
    ).toMatchObject({
      view: 'shown',
      current: false,
      choose: false,
    });
    const later = checked + (CHANNEL_SETUP_FRESH_SECONDS + 1) * 1000;
    expect(deviceChannelsView(HOME_CHANNEL_SETUP_MINOR, summary, later, owner)).toMatchObject({
      view: 'shown',
      choose: false,
    });
    expect(pushSetupView(HOME_CHANNEL_SETUP_MINOR, PUSH_EXAMPLES.summary.output, NOW, owner)).toMatchObject({
      view: 'shown',
      choose: true,
    });
  });

  it('sends a held token only back to its own box and call, while it holds', () => {
    const held = {
      box: 'box-linden',
      call: 'devices.channels',
      confirm: SETUP_TOKENS.landing,
      expires: CHANNEL_EXAMPLES.writerPreview.output.expires,
    } as const;
    const to = { box: 'box-linden', call: 'devices.channels' } as const;
    expect(setupConfirmInput(held, to, NOW, 'rq_landing_writer_1')).toEqual(
      CHANNEL_EXAMPLES.writerConfirm.input,
    );
    expect(setupConfirmInput(held, { ...to, box: 'box-other' }, NOW, 'rq_landing_writer_1')).toBeNull();
    expect(setupConfirmInput(held, { ...to, call: 'push.setup' }, NOW, 'rq_landing_writer_1')).toBeNull();
    expect(setupConfirmInput(held, to, Date.parse(held.expires), 'rq_landing_writer_1')).toBeNull();
    expect(setupConfirmInput(null, to, NOW, 'rq_landing_writer_1')).toBeNull();
    expect(setupConfirmInput(held, to, NOW, 'no')).toBeNull();
    const push = { ...held, call: 'push.setup', confirm: SETUP_TOKENS.keyRotate } as const;
    expect(
      setupConfirmInput(push, { box: 'box-linden', call: 'push.setup' }, NOW, 'rq_kitchen_key_1'),
    ).toEqual(PUSH_EXAMPLES.keyRotateConfirm.input);
    for (const call of ['devices.channels', 'push.setup'] as HomeCallName[]) {
      const sent = setupConfirmInput(
        { ...held, call: call as 'devices.channels' | 'push.setup' },
        { box: 'box-linden', call: call as 'devices.channels' | 'push.setup' },
        NOW,
        'rq_any_request',
      );
      expect(readCall('home_box', call, sent, HOME_CHANNEL_SETUP_MINOR, HOME_CHANNEL_SETUP_MINOR).ok).toBe(
        true,
      );
    }
  });
});
