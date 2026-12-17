import { describe, expect, it } from 'vitest';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../src/sizes.js';
import {
  CALL_EXAMPLES,
  EQUIPMENT_REQUEST,
  EQUIPMENT_REVIEW_EXAMPLES,
  EQUIPMENT_REVIEW_REFUSED,
  RULE_BURST_EXAMPLE,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  EQUIPMENT_CHOICES_MAX,
  EQUIPMENT_MODELS_MAX,
  EQUIPMENT_REVIEW_DEVICES,
  EQUIPMENT_REVIEW_REFUSALS,
  EQUIPMENT_REVIEW_ROUTES,
  EQUIPMENT_REVIEW_SECONDS,
  EQUIPMENT_STATUSES,
  EQUIPMENT_WRITES_MAX,
  type EquipmentEntry,
  EquipmentEntry as EquipmentEntrySchema,
  EquipmentPinned,
  type EquipmentReviewDevice,
  EquipmentReviewInput,
  EquipmentReviewOutput,
  type EquipmentReviewPreview,
  type EquipmentReviewRequest,
  equipmentConfirmCheck,
  equipmentConfirmInput,
  equipmentPreviewCheck,
  equipmentRequestKey,
  equipmentReviewForSupport,
  equipmentReviewRouteAllowed,
  equipmentReviewView,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_EQUIPMENT_MINOR,
  HOME_FLOWS_MINOR,
  HOME_ONLINE_SIGN_IN_MINOR,
  HOME_RULE_BURST_MINOR,
  type HomeCallName,
  homeAnswerOutput,
  maskEquipmentSerial,
  RuleBurst,
  RuleDetail,
  RuleRow,
  readCall,
} from '../src/v2/index.js';

const CALL = 'equipment.review';
const before = HOME_EQUIPMENT_MINOR - 1;
const NOW = Date.parse('2026-12-17T10:00:00+01:00');
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const inputs = [...Object.values(EQUIPMENT_REVIEW_EXAMPLES).map((e) => e.input), { action: 'list' }] as const;
const request: EquipmentReviewRequest = {
  ...EQUIPMENT_REQUEST,
  identity: { ...EQUIPMENT_REQUEST.identity },
  writes: [...EQUIPMENT_REQUEST.writes],
};
const list = EquipmentReviewOutput.parse(EQUIPMENT_REVIEW_EXAMPLES.list.output);
if (list.status !== 'list') throw new Error('the list example is a list');
const charger = list.devices.find((d) => d.device === 'car-charger') ?? null;
const preview = EquipmentReviewOutput.parse(
  EQUIPMENT_REVIEW_EXAMPLES.preview.output,
) as EquipmentReviewPreview;

describe('Home API 2.37: the owner’s equipment review', () => {
  it('is 2.37, after flows, and brings exactly one call', () => {
    expect(HOME_EQUIPMENT_MINOR).toBe(37);
    expect(HOME_EQUIPMENT_MINOR).toBe(HOME_FLOWS_MINOR + 1);
    expect(HOME_RULE_BURST_MINOR).toBe(HOME_EQUIPMENT_MINOR);
    expect(HOME_API).toEqual({ major: 2, minor: HOME_ONLINE_SIGN_IN_MINOR });
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_EQUIPMENT_MINOR)).toEqual([CALL]);
    expect(CALL_EXAMPLES[CALL]).toBe(EQUIPMENT_REVIEW_EXAMPLES.list);
  });

  it('is unknown to an older app or an older Home box, and to a Whombat', () => {
    for (const input of inputs) {
      expect(readCall('home_box', CALL, input, before, HOME_EQUIPMENT_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, HOME_EQUIPMENT_MINOR, before).ok).toBe(false);
      expect(readCall('whombat', CALL, input, HOME_EQUIPMENT_MINOR, HOME_EQUIPMENT_MINOR).ok).toBe(false);
      expect(readCall('home_box', CALL, input, HOME_EQUIPMENT_MINOR, HOME_EQUIPMENT_MINOR).ok).toBe(true);
    }
  });

  it('changes no older call’s answer: an app at 2.36 hears exactly what it did', () => {
    for (const name of HOME_CALL_NAMES) {
      if (HOME_CALLS[name].since >= HOME_EQUIPMENT_MINOR) continue;
      const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      expect(answerForMinor(name, output, HOME_EQUIPMENT_MINOR), name).toEqual(
        answerForMinor(name, output, before),
      );
      expect(answerForMinor(name, output, before), name).toEqual(answerForMinor(name, output, before - 1));
    }
  });

  it('is the owner’s alone, a change of devices, and never an admin’s, a shared screen’s or an assistant’s', () => {
    const spec = HOME_CALLS[CALL];
    expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'owner', screens: false, agents: false });
    expect(spec.changes).toBe('devices');
    expect('needFor' in spec).toBe(false);
    for (const input of inputs) {
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(CALL, person(role), input)).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
  });

  it('comes only by the home network: never a Whombat’s relay or the box’s own Link', () => {
    expect([...EQUIPMENT_REVIEW_ROUTES]).toEqual(['home_network']);
    expect(equipmentReviewRouteAllowed('home_network')).toBe(true);
    expect(equipmentReviewRouteAllowed('own_link')).toBe(false);
    expect(equipmentReviewRouteAllowed('whombat')).toBe(false);
    expect(EQUIPMENT_REVIEW_REFUSALS).toContain('route');
    expect(equipmentReviewView(HOME_EQUIPMENT_MINOR, { role: 'owner', route: 'home_network' })).toBe('shown');
    expect(equipmentReviewView(before, { role: 'owner', route: 'home_network' })).toBe('older');
    expect(equipmentReviewView(HOME_EQUIPMENT_MINOR, { role: 'owner', route: 'own_link' })).toBe(
      'unavailable',
    );
    expect(equipmentReviewView(HOME_EQUIPMENT_MINOR, { role: 'admin', route: 'home_network' })).toBe(
      'unavailable',
    );
    expect(equipmentReviewView(Number.NaN, { role: 'owner', route: 'home_network' })).toBe('older');
  });

  it('answers the box’s root socket the list only, so support never previews or stores a pin', () => {
    expect(equipmentReviewForSupport({ action: 'list' })).toBe(true);
    expect(
      equipmentReviewForSupport(EquipmentReviewInput.parse(EQUIPMENT_REVIEW_EXAMPLES.preview.input)),
    ).toBe(false);
    expect(
      equipmentReviewForSupport(EquipmentReviewInput.parse(EQUIPMENT_REVIEW_EXAMPLES.confirm.input)),
    ).toBe(false);
  });

  it('reads every example, and each answer fits its call', () => {
    for (const { input, output } of Object.values(EQUIPMENT_REVIEW_EXAMPLES)) {
      expect(EquipmentReviewInput.safeParse(input).success, JSON.stringify(input)).toBe(true);
      const read = EquipmentReviewOutput.safeParse(output);
      expect(read.success, read.error?.message).toBe(true);
    }
  });

  it('refuses a register, a bound, an address, a defaulted field or any other action before reading it', () => {
    expect(EQUIPMENT_REVIEW_REFUSED.length).toBeGreaterThanOrEqual(10);
    for (const { call, input } of EQUIPMENT_REVIEW_REFUSED) {
      const read = readCall('home_box', call, input, HOME_EQUIPMENT_MINOR, HOME_EQUIPMENT_MINOR);
      expect(read.ok, JSON.stringify(input)).toBe(false);
      if (!read.ok) expect(read.error.code).toBe('invalid_input');
    }
    // Nothing is defaulted: each field of the request is required.
    for (const key of ['device', 'revision', 'profile', 'identity', 'writes'] as const) {
      const { [key]: _gone, ...rest } = request;
      expect(EquipmentReviewInput.safeParse({ action: 'preview', ...rest }).success, key).toBe(false);
    }
    for (const key of ['model', 'serial', 'firmware'] as const) {
      const { [key]: _gone, ...identity } = request.identity;
      expect(EquipmentReviewInput.safeParse({ action: 'preview', ...request, identity }).success, key).toBe(
        false,
      );
    }
    const tooMany = Array.from({ length: EQUIPMENT_WRITES_MAX + 1 }, (_, i) => `w${i}`);
    expect(EquipmentReviewInput.safeParse({ action: 'preview', ...request, writes: tooMany }).success).toBe(
      false,
    );
  });

  it('shows no address, serial or token in the list or a refusal, and only a masked serial in a preview', () => {
    const serial = EQUIPMENT_REQUEST.identity.serial;
    for (const [name, { output }] of Object.entries(EQUIPMENT_REVIEW_EXAMPLES)) {
      const text = JSON.stringify(output);
      expect(text, name).not.toContain(serial);
      expect(text, name).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
      expect(text, name).not.toMatch(/host|address|register|unitId|port|detail/i);
      if (output.status !== 'preview') expect(text, name).not.toMatch(/[a-f0-9]{64}/);
    }
    expect(preview.identity.serial).toEqual({ tail: serial.slice(-2), length: serial.length });
    expect(maskEquipmentSerial('ABC1234')).toEqual({ tail: null, length: 7 });
    expect(maskEquipmentSerial(null)).toBeNull();
    // Every answer refuses a stray field instead of passing it on.
    const pinned = {
      device: 'victron-gx',
      status: 'pinned',
      profile: 'victron-gx-ess-standard',
      model: 'Cerbo GX',
      writes: [],
    };
    expect(EquipmentPinned.safeParse(pinned).success).toBe(true);
    expect(EquipmentPinned.safeParse({ ...pinned, serial }).success).toBe(false);
    expect(EquipmentPinned.safeParse({ ...pinned, host: 'gx.example.com' }).success).toBe(false);
    expect(
      EquipmentReviewOutput.safeParse({ status: 'refused', why: 'stale', revision: 3, detail: 'x' }).success,
    ).toBe(false);
    expect(
      EquipmentReviewOutput.safeParse({
        ...preview,
        identity: { ...preview.identity, serial },
      }).success,
    ).toBe(false);
    expect(
      EquipmentReviewOutput.safeParse({
        ...preview,
        identity: { ...preview.identity, serial: { tail: '7Q', length: 6 } },
      }).success,
    ).toBe(false);
  });

  it('lists only the three fixed devices, each once in order, with one of five statuses', () => {
    expect([...EQUIPMENT_REVIEW_DEVICES]).toEqual(['victron-gx', 'car-charger', 'ventilation']);
    expect([...EQUIPMENT_STATUSES].sort()).toEqual([
      'invalid',
      'missing',
      'pinned',
      'preserved',
      'read_only',
    ]);
    const entry = (device: string) => ({ device, status: 'read_only' });
    const read = (devices: unknown[]) =>
      EquipmentReviewOutput.safeParse({ status: 'list', revision: 1, devices }).success;
    expect(read([])).toBe(true);
    expect(read(EQUIPMENT_REVIEW_DEVICES.map(entry))).toBe(true);
    expect(read([entry('ventilation'), entry('victron-gx')])).toBe(false);
    expect(read([entry('car-charger'), entry('car-charger')])).toBe(false);
    expect(read([entry('boiler')])).toBe(false);
    expect(read([entry('knx-climate')])).toBe(false);
    // Choices only for a missing device, at least one, each naming the model among its identity fields.
    const choice = {
      profile: 'menerga-eddc4-thermocond',
      models: ['E-DDC4.0'],
      identity: ['model'],
      writes: ['target'],
    };
    expect(
      EquipmentEntrySchema.safeParse({ device: 'ventilation', status: 'missing', choices: [choice] }).success,
    ).toBe(true);
    expect(
      EquipmentEntrySchema.safeParse({ device: 'ventilation', status: 'missing', choices: [] }).success,
    ).toBe(false);
    expect(
      EquipmentEntrySchema.safeParse({
        device: 'ventilation',
        status: 'missing',
        choices: [{ ...choice, identity: ['serial'] }],
      }).success,
    ).toBe(false);
    expect(
      EquipmentEntrySchema.safeParse({ device: 'ventilation', status: 'missing', choices: [choice, choice] })
        .success,
    ).toBe(false);
    expect(
      EquipmentEntrySchema.safeParse({ device: 'ventilation', status: 'preserved', choices: [choice] })
        .success,
    ).toBe(false);
    expect(
      EquipmentEntrySchema.safeParse({ device: 'victron-gx', status: 'invalid', why: 'pin_stale' }).success,
    ).toBe(true);
    expect(
      EquipmentEntrySchema.safeParse({ device: 'victron-gx', status: 'invalid', why: 'tampered' }).success,
    ).toBe(false);
  });

  it('keeps its largest list and preview within one message', () => {
    const word = (i: number) => `w${String(i).padStart(2, '0')}${'x'.repeat(36)}`;
    const writes = Array.from({ length: EQUIPMENT_WRITES_MAX }, (_, i) => word(i));
    const choice = (c: number) => ({
      profile: word(c),
      models: Array.from(
        { length: EQUIPMENT_MODELS_MAX },
        (_, m) => `${'M'.repeat(60)}${String(m).padStart(4, '0')}`,
      ),
      identity: ['model', 'serial', 'firmware'],
      writes,
    });
    const devices = EQUIPMENT_REVIEW_DEVICES.map((device) => ({
      device,
      status: 'missing',
      choices: Array.from({ length: EQUIPMENT_CHOICES_MAX }, (_, c) => choice(c)),
    }));
    const largest = EquipmentReviewOutput.parse({ status: 'list', revision: 1_000_000_000, devices });
    expect(homeJsonBytes(largest)).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
    const bigPreview = EquipmentReviewOutput.parse({
      ...preview,
      profile: word(0),
      identity: { model: 'M'.repeat(64), serial: { tail: 'AB', length: 64 }, firmware: 'F'.repeat(32) },
      writes: writes.map((w) => ({
        word: w,
        bounds: { kind: 'enum', allowed: Array.from({ length: 16 }, (_, i) => `s${i}${'z'.repeat(36)}`) },
        independent: true,
      })),
      keptOff: [],
    });
    expect(homeJsonBytes(bigPreview)).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
  });
});

describe('equipment.review: a missing pin, never a present one', () => {
  const box = (entry: EquipmentEntry | null, revision = 41) => ({ revision, entry });

  it('checks a preview in order, and never previews over a pin, a preserved endpoint or a read-only device', () => {
    expect(equipmentPreviewCheck(request, box(charger))).toMatchObject({
      do: 'preview',
      choice: { profile: request.profile },
    });
    expect(equipmentPreviewCheck(request, box(charger, 42))).toEqual({ do: 'refuse', why: 'stale' });
    expect(equipmentPreviewCheck(request, box(null))).toEqual({ do: 'refuse', why: 'unknown_device' });
    const other: EquipmentEntry = { device: 'ventilation', status: 'read_only' };
    expect(equipmentPreviewCheck(request, box(other))).toEqual({ do: 'refuse', why: 'unknown_device' });
    const present: EquipmentEntry[] = [
      { device: 'car-charger', status: 'pinned', profile: 'victron-evcs-32a-v2', model: '49187', writes: [] },
      { device: 'car-charger', status: 'invalid', why: 'pin_invalid' },
      { device: 'car-charger', status: 'invalid', why: 'source_mismatch' },
      { device: 'car-charger', status: 'preserved' },
      { device: 'car-charger', status: 'read_only' },
    ];
    for (const entry of present)
      expect(equipmentPreviewCheck(request, box(entry)), entry.status).toEqual({
        do: 'refuse',
        why: 'not_missing',
      });
    const ask = (over: Partial<EquipmentReviewRequest>) =>
      equipmentPreviewCheck({ ...request, ...over }, box(charger));
    expect(ask({ profile: 'victron-gx-ess-standard' })).toEqual({ do: 'refuse', why: 'unknown_profile' });
    expect(ask({ identity: { ...request.identity, model: '49188' } })).toEqual({
      do: 'refuse',
      why: 'unsupported_model',
    });
    expect(ask({ identity: { ...request.identity, model: 'evcs 32a v2' } })).toEqual({
      do: 'refuse',
      why: 'unsupported_model',
    });
    expect(ask({ identity: { ...request.identity, serial: null } })).toEqual({
      do: 'refuse',
      why: 'identity_required',
    });
    expect(ask({ identity: { ...request.identity, firmware: null } })).toEqual({
      do: 'refuse',
      why: 'identity_required',
    });
    expect(ask({ writes: ['charging', 'mode'] })).toEqual({ do: 'refuse', why: 'write_not_offered' });
    // Fewer writes, or none (only the safe stop), are the owner's to choose.
    expect(ask({ writes: ['current'] }).do).toBe('preview');
    expect(ask({ writes: [] })).toEqual({ do: 'refuse', why: 'write_not_offered' });
  });

  const pending = (
    over: Partial<NonNullable<Parameters<typeof equipmentConfirmCheck>[1]['pending']>> = {},
  ) => ({
    confirm: preview.confirm,
    person: 'prn_owner',
    device: 'car-charger' as EquipmentReviewDevice,
    request: equipmentRequestKey(request),
    expires: NOW + EQUIPMENT_REVIEW_SECONDS * 1000,
    ...over,
  });
  const confirm = { action: 'confirm', ...request, confirm: preview.confirm } as const;
  const check = (
    input = confirm as Parameters<typeof equipmentConfirmCheck>[0],
    over: Partial<Parameters<typeof equipmentConfirmCheck>[1]> = {},
  ) =>
    equipmentConfirmCheck(input, {
      now: NOW,
      revision: 41,
      person: 'prn_owner',
      pending: pending(),
      ...over,
    });

  it('confirms only the same request, with its own token, while it holds and nothing changed', () => {
    expect(EQUIPMENT_REVIEW_SECONDS).toBe(300);
    expect(check()).toEqual({ do: 'apply' });
    // The writes are a set: their order is not a different request.
    expect(check({ ...confirm, writes: ['current', 'charging'] })).toEqual({ do: 'apply' });
    const refuse = (why: string) => ({ do: 'refuse', why });
    expect(check(confirm, { pending: null })).toEqual(refuse('unknown_confirm'));
    expect(check({ ...confirm, confirm: 'ab'.repeat(32) })).toEqual(refuse('unknown_confirm'));
    expect(check(confirm, { person: 'prn_admin' })).toEqual(refuse('unknown_confirm'));
    expect(check({ ...confirm, device: 'victron-gx' })).toEqual(refuse('unknown_confirm'));
    expect(check(confirm, { now: NOW + EQUIPMENT_REVIEW_SECONDS * 1000 })).toEqual(refuse('expired'));
    expect(check(confirm, { now: Number.NaN })).toEqual(refuse('expired'));
    expect(check({ ...confirm, writes: ['charging'] })).toEqual(refuse('mismatch'));
    expect(check({ ...confirm, profile: 'victron-evcs-16a-limited' })).toEqual(refuse('mismatch'));
    expect(check({ ...confirm, identity: { ...confirm.identity, serial: 'HQ2231XYZ7R' } })).toEqual(
      refuse('mismatch'),
    );
    expect(check({ ...confirm, identity: { ...confirm.identity, firmware: '1.28' } })).toEqual(
      refuse('mismatch'),
    );
    expect(check({ ...confirm, revision: 40 })).toEqual(refuse('mismatch'));
    expect(check(confirm, { revision: 42 })).toEqual(refuse('stale'));
  });

  it('lets an app confirm a preview only when it answers exactly what was asked, while it holds', () => {
    expect(equipmentConfirmInput(request, preview, NOW)).toEqual(confirm);
    expect(equipmentConfirmInput(request, preview, Date.parse(preview.expires))).toBeNull();
    expect(equipmentConfirmInput(request, preview, Number.NaN)).toBeNull();
    expect(equipmentConfirmInput({ ...request, writes: ['charging'] }, preview, NOW)).toBeNull();
    expect(
      equipmentConfirmInput(request, { ...preview, profile: 'victron-evcs-16a-limited' }, NOW),
    ).toBeNull();
    expect(equipmentConfirmInput(request, { ...preview, revision: 42 }, NOW)).toBeNull();
    expect(
      equipmentConfirmInput(request, { ...preview, identity: { ...preview.identity, serial: null } }, NOW),
    ).toBeNull();
    expect(
      equipmentConfirmInput(
        request,
        { ...preview, identity: { ...preview.identity, firmware: '1.20' } },
        NOW,
      ),
    ).toBeNull();
    const widened = {
      ...preview,
      writes: [...preview.writes, { word: 'mode', bounds: { kind: 'boolean' as const }, independent: true }],
    };
    expect(equipmentConfirmInput(request, widened, NOW)).toBeNull();
  });

  it('never shows a write both allowed and kept off, or twice', () => {
    const both = { ...preview, keptOff: ['charging'] };
    expect(EquipmentReviewOutput.safeParse(both).success).toBe(false);
    const twice = { ...preview, writes: [preview.writes[0], preview.writes[0]] };
    expect(EquipmentReviewOutput.safeParse(twice).success).toBe(false);
  });
});

describe('a rule’s burst (2.37)', () => {
  const RULE_CALLS = [
    'rules',
    'rule',
    'rules.save',
    'rules.switch',
  ] as const satisfies readonly HomeCallName[];
  const withBurst = (name: (typeof RULE_CALLS)[number]) => {
    const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output) as Record<string, unknown>;
    if (name === 'rules') {
      const rules = (output.rules as Record<string, unknown>[]).map((r) => ({
        ...r,
        burst: RULE_BURST_EXAMPLE,
      }));
      return homeAnswerOutput(name, { ...output, rules });
    }
    return homeAnswerOutput(name, { ...output, burst: RULE_BURST_EXAMPLE });
  };

  it('reads as more commands than a limit, within a window, naming no device', () => {
    expect(RuleBurst.parse(RULE_BURST_EXAMPLE)).toEqual(RULE_BURST_EXAMPLE);
    expect(RuleBurst.safeParse({ ...RULE_BURST_EXAMPLE, part: 'until_do', perDevice: false }).success).toBe(
      true,
    );
    const refused = [
      { ...RULE_BURST_EXAMPLE, deviceId: 'kitchen-light' },
      { ...RULE_BURST_EXAMPLE, device: 'kitchen-light' },
      { ...RULE_BURST_EXAMPLE, part: 'until' },
      { ...RULE_BURST_EXAMPLE, commands: 36 },
      { ...RULE_BURST_EXAMPLE, commands: 2 ** 53 },
      { ...RULE_BURST_EXAMPLE, windowMs: 0 },
      { ...RULE_BURST_EXAMPLE, windowMs: 1.5 },
      { ...RULE_BURST_EXAMPLE, max: -1 },
      { ...RULE_BURST_EXAMPLE, perDevice: undefined },
    ];
    for (const burst of refused)
      expect(RuleBurst.safeParse(burst).success, JSON.stringify(burst)).toBe(false);
    expect(
      RuleBurst.safeParse({ ...RULE_BURST_EXAMPLE, commands: Number.MAX_SAFE_INTEGER, max: 0 }).success,
    ).toBe(true);
    const row = CALL_EXAMPLES.rules.output.rules[0];
    expect(RuleRow.parse({ ...row, burst: RULE_BURST_EXAMPLE }).burst).toEqual(RULE_BURST_EXAMPLE);
    expect(RuleRow.safeParse({ ...row, burst: { ...RULE_BURST_EXAMPLE, deviceId: 'x' } }).success).toBe(
      false,
    );
    expect(RuleDetail.parse({ ...CALL_EXAMPLES.rule.output, burst: RULE_BURST_EXAMPLE }).burst).toBeDefined();
  });

  /** `answerForMinor` for one of several calls, whose outputs differ. */
  const answer = (name: HomeCallName, output: unknown, minor: number): unknown =>
    answerForMinor(name, output as never, minor);

  it('reaches an app at 2.37, and an older app hears every rule answer exactly as before', () => {
    for (const name of RULE_CALLS) {
      const given = withBurst(name);
      const plain = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      expect(JSON.stringify(answer(name, given, HOME_EQUIPMENT_MINOR)), name).toContain('"burst"');
      for (const minor of [before, 30, 14, 2])
        expect(answer(name, given, minor), `${name} at ${minor}`).toEqual(answer(name, plain, minor));
      // Without a burst nothing is copied.
      if (name !== 'rules') expect(answer(name, plain, before)).toEqual(plain);
    }
    const rules = homeAnswerOutput('rules', CALL_EXAMPLES.rules.output);
    expect(answerForMinor('rules', rules, before)).toBe(rules);
  });
});
