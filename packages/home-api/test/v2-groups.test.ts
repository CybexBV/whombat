import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  GROUP_EXAMPLES,
  GROUP_MEMBERS,
  GROUP_REFS,
  GROUP_ROWS,
  GROUP_TOKENS,
  GROUPS_REFUSED,
  GROUPS_SUMMARY,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  GROUP_CONFIRM_SECONDS,
  GROUP_DETAIL_MEMBERS_MAX,
  GROUP_DETAIL_RULES_MAX,
  GROUP_MEMBERS_PAGE_MAX,
  GROUP_MEMBERS_PAGE_MIN,
  GROUP_NEXT,
  GROUP_PREVIEW_MEMBERS_MAX,
  GROUP_PREVIEW_RULES_MAX,
  GROUPS_PAGE_MAX,
  GROUPS_PAGE_MIN,
  GROUPS_REFUSALS,
  GROUPS_ROUTES,
  GroupMember,
  type GroupPreviewBox,
  type GroupPreviewInput,
  GroupRow,
  GroupsInput,
  GroupsOutput,
  GroupsSummary,
  groupConfirmCheck,
  groupModeFits,
  groupNeedsReview,
  groupPreviewCheck,
  groupsConfirmInput,
  groupsRouteAllowed,
  groupsView,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CHANNEL_SETUP_MINOR,
  HOME_GROUPS_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  type HomeCallName,
  homeAnswerOutput,
  homeJsonBytes,
  LOCAL_GROUP_MEMBERS_MAX,
  LOCAL_GROUPS_MAX,
  readCall,
  SETUP_CONFIRM_SECONDS,
} from '../src/v2/index.js';

const CALL = 'groups';
const NOW = Date.parse('2026-12-17T10:00:30+01:00');
const before = HOME_GROUPS_MINOR - 1;
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const owner = { role: 'owner', route: 'home_network', connected: true } as const;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** A made-up reference of the Home box's own kind, distinct for each `i` below 1024. */
const ref = (prefix: string, i: number) => `${prefix}_${'a'.repeat(14)}${BASE32[i >> 5]}${BASE32[i & 31]}`;
const inputs = Object.values(GROUP_EXAMPLES).map((e) => e.input);
const read = (data: unknown) => GroupsOutput.safeParse(data);

describe('Home API 2.26: groups', () => {
  it('is 2.26, after channel review, and brings exactly one call', () => {
    expect(HOME_GROUPS_MINOR).toBe(HOME_CHANNEL_SETUP_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_GROUPS_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_GROUPS_MINOR)).toEqual([CALL]);
    expect(CALL_EXAMPLES[CALL]).toBe(GROUP_EXAMPLES.summary);
  });

  it('is unknown to an older app or an older Home box, and to a Whombat', () => {
    for (const input of inputs) {
      expect(readCall('home_box', CALL, input, before, HOME_GROUPS_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, HOME_GROUPS_MINOR, before).ok).toBe(false);
      expect(readCall('whombat', CALL, input, HOME_GROUPS_MINOR, HOME_GROUPS_MINOR).ok).toBe(false);
      expect(readCall('home_box', CALL, input, HOME_GROUPS_MINOR, HOME_GROUPS_MINOR).ok).toBe(true);
    }
  });

  it('changes no older call’s answer: an app at 2.25 hears exactly what it did', () => {
    for (const name of HOME_CALL_NAMES) {
      if (HOME_CALLS[name].since >= HOME_GROUPS_MINOR) continue;
      const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      expect(answerForMinor(name, output, HOME_GROUPS_MINOR), name).toEqual(
        answerForMinor(name, output, before),
      );
    }
  });

  it('is the owner’s alone, reads too, and never a shared screen’s or an assistant’s', () => {
    const spec = HOME_CALLS[CALL];
    expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'owner', screens: false, agents: false });
    expect(spec.changes).toBe('rules');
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

  it('comes only by the home network or the box’s own Link, never a Whombat’s relay', () => {
    expect([...GROUPS_ROUTES]).toEqual(['home_network', 'own_link']);
    expect(groupsRouteAllowed('home_network')).toBe(true);
    expect(groupsRouteAllowed('own_link')).toBe(true);
    expect(groupsRouteAllowed('whombat')).toBe(false);
    expect(GROUPS_REFUSALS).toContain('route');
    expect(GROUP_CONFIRM_SECONDS).toBe(SETUP_CONFIRM_SECONDS);
  });

  it('reads every example, and each answer fits the call', () => {
    for (const [name, { input, output }] of Object.entries(GROUP_EXAMPLES)) {
      expect(GroupsInput.safeParse(input).success, name).toBe(true);
      const parsed = read(output);
      expect(parsed.success, `${name}: ${parsed.error?.message}`).toBe(true);
      expect(() => homeAnswerOutput(CALL, output)).not.toThrow();
    }
  });

  it('refuses inputs that would carry Home Assistant’s ids, too many members or no revision', () => {
    expect(GROUPS_REFUSED.length).toBeGreaterThanOrEqual(12);
    for (const { call, input } of GROUPS_REFUSED) {
      const got = readCall('home_box', call, input, HOME_GROUPS_MINOR, HOME_GROUPS_MINOR);
      expect(got.ok, JSON.stringify(input)).toBe(false);
      if (!got.ok) expect(got.error.code).toBe('invalid_input');
    }
  });

  it('carries no Home Assistant id, address or credential in any example, and passes no stray field on', () => {
    const json = JSON.stringify(GROUP_EXAMPLES);
    expect(json).not.toMatch(
      /(?<![\w-])(light|switch|binary_sensor|sensor|group|lock|fan|cover|input_boolean|area)\.[a-z0-9_]+/,
    );
    expect(json).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/); // IPv4
    expect(json).not.toMatch(/\b[0-9a-f]{2}(?::[0-9a-f]{2}){5,7}\b/i); // MAC or EUI-64
    expect(json).not.toMatch(
      /entity_?id|unique_?id|area_?id|object_?id|yaml|template|service|password|secret/i,
    );
    expect(GroupRow.safeParse({ ...GROUP_ROWS.studyPower, entityId: 'switch.study_power' }).success).toBe(
      false,
    );
    const [lock] = GROUP_MEMBERS.studyPower;
    expect(GroupMember.safeParse({ ...lock, via: ['switch.study_power'] }).success).toBe(false);
  });

  it('keeps pages within bounds: never more than the most, and the fewest fit one message at their largest', () => {
    for (const [action, most] of [
      ['groups', GROUPS_PAGE_MAX],
      ['members', GROUP_MEMBERS_PAGE_MAX],
    ] as const) {
      const base = action === 'members' ? { action, group: GROUP_REFS.kitchenArea } : { action };
      expect(GroupsInput.safeParse({ ...base, limit: most + 1 }).success).toBe(false);
      expect(GroupsInput.safeParse({ ...base, limit: 0 }).success).toBe(false);
      expect(GroupsInput.parse(base)).toMatchObject({ limit: most });
    }
    const long = 'ー'.repeat(80);
    const device = (i: number) => `d${String(i).padStart(4, '0')}${'x'.repeat(59)}`;
    const value = (i: number) => `${device(i)}.${'v'.repeat(40)}`;
    const row = (i: number) => ({
      ...GROUP_ROWS.studyPower,
      group: ref('hg', i),
      name: long,
      room: 'r'.repeat(64),
      version: 1_000_000_000,
      reads: `helper.${'w'.repeat(40)}`,
      helper: 'kept_owner_edit',
      blocked: ['cycle', 'too_deep', 'too_many_members', 'no_value', 'inverted', 'mixed_readings'],
      members: { total: 1_000_000, added: 1_000_000, removed: 1_000_000, moved: 0, unmatched: 1_000_000 },
      writes: { allowed: 500_000, pending: 500_000 },
      rules: 1_000_000,
      held: 1_000_000,
      reviewed: { by: long, at: '2026-12-17T10:00:00.000+01:00' },
    });
    const page = {
      status: 'groups',
      revision: 1_000_000_000,
      rows: Array.from({ length: GROUPS_PAGE_MIN }, (_, i) => row(i)),
      next: 'x'.repeat(64),
    };
    expect(read(page).success, read(page).error?.message).toBe(true);
    expect(homeJsonBytes(page)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    expect(
      read({ ...page, rows: Array.from({ length: GROUPS_PAGE_MAX + 1 }, (_, i) => row(i)) }).success,
    ).toBe(false);

    const member = (i: number) => ({
      value: value(i),
      device: device(i),
      target: ref('ht', i),
      name: long,
      room: 'r'.repeat(64),
      kind: 'ventilation',
      write: 'allowed',
      change: { change: 'moved', from: 'f'.repeat(64) },
      problem: 'unavailable',
      inverted: true,
      depth: 8,
    });
    const members = {
      status: 'members',
      revision: 1_000_000_000,
      group: GROUP_REFS.kitchenArea,
      version: 1_000_000_000,
      members: Array.from({ length: GROUP_MEMBERS_PAGE_MIN }, (_, i) => member(i)),
      next: 'x'.repeat(64),
    };
    expect(read(members).success, read(members).error?.message).toBe(true);
    expect(homeJsonBytes(members)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);

    // A group's detail and a preview at their largest fit one message too.
    const rule = (i: number) => ({
      rule: ref('hr', i),
      name: long,
      uses: 'both',
      scene: ref('hs', i),
      state: 'held',
    });
    const detail = {
      status: 'group',
      revision: 1_000_000_000,
      group: {
        ...row(0),
        members: { total: GROUP_DETAIL_MEMBERS_MAX + 1, added: 0, removed: 0, moved: 0, unmatched: 0 },
        writes: { allowed: 1, pending: 0 },
        rules: GROUP_DETAIL_RULES_MAX + 1,
        held: GROUP_DETAIL_RULES_MAX,
      },
      members: Array.from({ length: GROUP_DETAIL_MEMBERS_MAX }, (_, i) => member(i)),
      membersMore: 1,
      effects: ['power', 'brightness', 'position', 'stop', 'setpoint', 'current', 'speed'].map((action) => ({
        action,
        reaches: 1_000_000,
        pending: 1_000_000,
        rules: 1_000_000,
        scenes: 1_000_000,
      })),
      rules: Array.from({ length: GROUP_DETAIL_RULES_MAX }, (_, i) => rule(i)),
      rulesMore: 1,
      next: ['approve', 'choose_writer', 'bring_in_again'],
    };
    expect(read(detail).success, read(detail).error?.message).toBe(true);
    expect(homeJsonBytes(detail)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);

    const previewMember = (i: number) => ({
      value: value(i),
      name: long,
      room: 'r'.repeat(64),
      change: 'removed',
      before: 'allowed',
      after: 'none',
    });
    const preview = {
      status: 'preview',
      revision: 1_000_000_000,
      change: { kind: 'approve', group: GROUP_REFS.studyPower, version: 1_000_000_000 },
      group: GROUP_REFS.studyPower,
      version: 1_000_000_000,
      confirm: GROUP_TOKENS.studyApprove,
      expires: '2026-12-17T10:05:00.000+01:00',
      members: Array.from({ length: GROUP_PREVIEW_MEMBERS_MAX }, (_, i) => previewMember(i)),
      membersMore: 1_000_000,
      writes: { gained: 0, lost: 1_000_000 },
      reads: { before: `helper.${'w'.repeat(40)}`, after: `helper.${'w'.repeat(40)}`, helper: 'updated' },
      rules: Array.from({ length: GROUP_PREVIEW_RULES_MAX }, (_, i) => ({
        rule: ref('hr', i),
        name: long,
        effect: i % 2 ? 'narrowed' : 'reads_changed',
        members: 1_000_000,
      })),
      rulesMore: 1_000_000,
    };
    expect(read(preview).success, read(preview).error?.message).toBe(true);
    expect(homeJsonBytes(preview)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });

  it('points next steps only at calls that exist, with the role they need', () => {
    for (const { call, need } of Object.values(GROUP_NEXT)) {
      expect(HOME_CALL_NAMES).toContain(call);
      expect(HOME_CALLS[call as HomeCallName].need).toBe(need);
    }
  });
});

describe('groups: what a group may write', () => {
  const member = (changed: Record<string, unknown>) => ({ ...GROUP_MEMBERS.kitchenArea[1], ...changed });

  it('keeps a member Home has no value for listed, and never writes it', () => {
    const [unmatched] = GROUP_MEMBERS.outdoorTemp;
    expect(GroupMember.safeParse(unmatched).success).toBe(true);
    expect(GroupMember.safeParse({ ...unmatched, write: 'reads' }).success).toBe(false);
    expect(GroupMember.safeParse({ ...unmatched, problem: null }).success).toBe(false);
    expect(
      GroupMember.safeParse({ ...unmatched, target: GROUP_MEMBERS.livingLights[0].target }).success,
    ).toBe(false);
    expect(GroupMember.safeParse(member({ problem: 'no_value' })).success).toBe(false);
  });

  it('never writes a guess, a tie, or a member that left; a value belongs to its device', () => {
    expect(GroupMember.safeParse(member({})).success).toBe(true);
    for (const problem of ['inferred', 'tie'] as const) {
      expect(GroupMember.safeParse(member({ problem })).success).toBe(false);
      expect(GroupMember.safeParse(member({ problem, write: 'pending' })).success).toBe(false);
      expect(GroupMember.safeParse(member({ problem, write: 'reads' })).success).toBe(true);
    }
    // A device that reports nothing now keeps what was reviewed: the landing's stale sensor stays in the group.
    expect(GroupMember.safeParse(member({ problem: 'unavailable' })).success).toBe(true);
    expect(GroupMember.safeParse(member({ change: { change: 'removed' } })).success).toBe(false);
    expect(GroupMember.safeParse(member({ change: { change: 'removed' }, write: 'none' })).success).toBe(
      true,
    );
    expect(GroupMember.safeParse(member({ device: 'kitchen-pendant' })).success).toBe(false);
    expect(GroupMember.safeParse(member({ change: { change: 'moved', from: 'kitchen' } })).success).toBe(
      false,
    );
    expect(GroupMember.safeParse(member({ depth: 9 })).success).toBe(false);
  });

  it('has nothing waiting on a reviewed group, and writes nothing through one that is gone or unreadable', () => {
    for (const row of Object.values(GROUP_ROWS)) expect(GroupRow.safeParse(row).success, row.name).toBe(true);
    const study = GROUP_ROWS.studyPower;
    expect(GroupRow.safeParse({ ...study, review: 'reviewed' }).success).toBe(false);
    expect(GroupRow.safeParse({ ...GROUP_ROWS.gardenLights, review: 'gone' }).success).toBe(false);
    expect(
      GroupRow.safeParse({ ...study, review: 'unreadable', writes: { allowed: 0, pending: 3 } }).success,
    ).toBe(true);
    expect(GroupRow.safeParse({ ...study, review: 'unreadable' }).success).toBe(false);
    expect(GroupRow.safeParse({ ...study, review: 'new' }).success).toBe(false);
    expect(GroupRow.safeParse({ ...study, held: 2 }).success).toBe(false);
    expect(GroupRow.safeParse({ ...study, writes: { allowed: 3, pending: 1 } }).success).toBe(false);
  });

  it('reads a group through its helper only, never an area, and says why a helper was refused', () => {
    expect(GroupRow.safeParse({ ...GROUP_ROWS.studyPower, helper: 'word_taken' }).success).toBe(false);
    expect(GroupRow.safeParse({ ...GROUP_ROWS.studyPower, helper: 'word_taken', reads: null }).success).toBe(
      true,
    );
    expect(
      GroupRow.safeParse({ ...GROUP_ROWS.kitchenArea, helper: 'installed', reads: 'helper.kitchen' }).success,
    ).toBe(false);
    expect(GroupRow.safeParse({ ...GROUP_ROWS.outdoorTemp, blocked: [] }).success).toBe(false);
    expect(GroupRow.safeParse({ ...GROUP_ROWS.outdoorTemp, blocked: ['operator', 'operator'] }).success).toBe(
      false,
    );
    expect(groupModeFits('group', 'median')).toBe(false);
    expect(groupModeFits('aggregate', 'median')).toBe(true);
    expect(groupModeFits('local', 'any')).toBe(false);
    expect(GroupRow.safeParse({ ...GROUP_ROWS.livingLights, mode: 'any' }).success).toBe(false);
  });

  it('keeps a local group the owner’s: reviewed by them, never new or gone', () => {
    const living = GROUP_ROWS.livingLights;
    expect(GroupRow.safeParse({ ...living, reviewed: null }).success).toBe(false);
    expect(
      GroupRow.safeParse({ ...living, review: 'gone', writes: { allowed: 0, pending: 0 } }).success,
    ).toBe(false);
    // A member whose writer came back waits for the owner like an imported one.
    const changed = { ...living, review: 'changed', writes: { allowed: 2, pending: 1 } };
    expect(GroupRow.safeParse(changed).success).toBe(true);
    expect(groupNeedsReview(GroupRow.parse(changed))).toBe(true);
    expect(groupNeedsReview(GroupRow.parse(living))).toBe(false);
  });

  it('lists every member and rule of a group, and offers approval first while a write waits', () => {
    const detail = GROUP_EXAMPLES.group.output;
    expect(read({ ...detail, next: [] }).success).toBe(false);
    expect(read({ ...detail, membersMore: 1 }).success).toBe(false);
    expect(read({ ...detail, rules: [], rulesMore: 0 }).success).toBe(false);
    const heldReader = { ...detail.rules[0], uses: 'reads', state: 'held' };
    expect(read({ ...detail, rules: [heldReader] }).success).toBe(false);
    expect(read({ ...detail, rules: [{ ...detail.rules[0], state: 'held' }] }).success).toBe(false);
    expect(read({ ...detail, effects: [{ ...detail.effects[0], reaches: 0, pending: 0 }] }).success).toBe(
      false,
    );
  });

  it('counts no more local groups than a box keeps, and only groups that exist', () => {
    expect(GroupsSummary.safeParse(GROUPS_SUMMARY).success).toBe(true);
    const tooMany = { ...GROUPS_SUMMARY, groups: { ...GROUPS_SUMMARY.groups, local: LOCAL_GROUPS_MAX + 1 } };
    expect(GroupsSummary.safeParse(tooMany).success).toBe(false);
    const more = { ...GROUPS_SUMMARY, review: { new: 3, changed: 3, gone: 1 } };
    expect(GroupsSummary.safeParse(more).success).toBe(false);
  });
});

describe('groups: no silent broadening', () => {
  it('rebuilds a motion group with a stale member, a moved fan, a new lock and a light that left', () => {
    // The landing's sensor reports nothing, yet stays a member; the porch's joined and only reads.
    const hall = GROUP_MEMBERS.hallMotion;
    expect(hall.find((m) => m.problem === 'unavailable')?.write).toBe('reads');
    expect(hall.filter((m) => m.change.change === 'added').map((m) => m.write)).toEqual(['reads']);
    expect(GROUP_ROWS.hallMotion.helper).toBe('kept_live');
    // The study's fan moved room and is still written; the lock joined, and nothing writes it yet.
    const study = GROUP_MEMBERS.studyPower;
    expect(study.find((m) => m.change.change === 'moved')).toMatchObject({
      write: 'allowed',
      room: 'guest-room',
    });
    expect(study.find((m) => m.change.change === 'added')).toMatchObject({
      value: 'study-lock.on',
      write: 'pending',
    });
    expect(GROUP_ROWS.studyPower.writes).toEqual({ allowed: 2, pending: 1 });
    expect(GROUP_EXAMPLES.group.output.effects).toEqual([
      { action: 'power', reaches: 2, pending: 1, rules: 1, scenes: 0 },
    ]);
    // The kitchen's spot left: nothing writes it through the kitchen's lights from then on.
    expect(GROUP_MEMBERS.kitchenArea.find((m) => m.change.change === 'removed')?.write).toBe('none');
    expect(GROUP_ROWS.kitchenArea.writes).toEqual({ allowed: 2, pending: 0 });
  });

  it('approves only what the preview showed, and holds the rule that would reach the lock', () => {
    const preview = GROUP_EXAMPLES.approvePreview.output;
    expect(preview.rules).toEqual([expect.objectContaining({ effect: 'held' })]);
    const saved = GROUP_EXAMPLES.confirm.output;
    expect(saved.group.writes).toEqual({ allowed: 3, pending: 0 });
    expect(saved.group.held).toBe(1);
    expect(saved.summary.held).toBe(GROUPS_SUMMARY.held + 1);
    // A reader that joined redefines the helper a switched-on rule reads, and grants nothing.
    const motion = GROUP_EXAMPLES.motionPreview.output;
    expect(motion.writes).toEqual({ gained: 0, lost: 0 });
    expect(motion.rules.map((r) => r.effect)).toEqual(['reads_changed']);
  });

  it('refuses a preview that broadens, runs a rule or says less than the change does', () => {
    const approve = GROUP_EXAMPLES.approvePreview.output;
    const [lock, fan, desk] = approve.members;
    expect(read(approve).success).toBe(true);
    // Something Home only reads, or a member nobody listed, never becomes written by an approval.
    expect(read({ ...approve, members: [{ ...lock, before: 'reads' }, fan, desk] }).success).toBe(false);
    expect(read({ ...approve, members: [{ ...lock, after: 'pending' }, fan, desk] }).success).toBe(false);
    expect(read({ ...approve, members: [{ ...fan, before: 'none', change: 'kept' }, desk] }).success).toBe(
      false,
    );
    expect(read({ ...approve, writes: { gained: 0, lost: 0 } }).success).toBe(false);
    expect(read({ ...approve, rules: [{ ...approve.rules[0], effect: 'runs' }] }).success).toBe(false);
    expect(read({ ...approve, rules: [{ ...approve.rules[0], effect: 'narrowed' }] }).success).toBe(false);
    expect(read({ ...approve, members: [] }).success).toBe(false);
    expect(read({ ...approve, confirm: undefined }).success).toBe(false);
    expect(read({ ...approve, version: 4 }).success).toBe(false);
    expect(read({ ...approve, group: GROUP_REFS.hallMotion }).success).toBe(false);
    expect(read({ ...approve, reads: { ...approve.reads, helper: 'updated', after: null } }).success).toBe(
      false,
    );

    const edit = GROUP_EXAMPLES.editPreview.output;
    expect(read(edit).success).toBe(true);
    const [shelf, ...others] = edit.members;
    expect(read({ ...edit, members: [{ ...shelf, value: 'living-lamp.on' }, ...others] }).success).toBe(
      false,
    );
    expect(read({ ...edit, members: [{ ...shelf, change: 'kept' }, ...others] }).success).toBe(false);

    const create = GROUP_EXAMPLES.createPreview.output;
    expect(read(create).success).toBe(true);
    expect(read({ ...create, rules: [{ ...approve.rules[0], effect: 'held' }] }).success).toBe(false);
    expect(read({ ...create, group: GROUP_REFS.livingLights }).success).toBe(false);
    expect(read({ ...create, members: create.members.slice(1) }).success).toBe(false);

    const remove = GROUP_EXAMPLES.removePreview.output;
    expect(read(remove).success).toBe(true);
    const [path, wall] = remove.members;
    expect(read({ ...remove, members: [{ ...path, after: 'allowed' }, wall] }).success).toBe(false);
    expect(read({ ...remove, writes: { gained: 0, lost: 1 } }).success).toBe(false);
  });

  it('leaves nothing waiting after a first approval or a new group, and no group after removing it', () => {
    const saved = GROUP_EXAMPLES.confirm.output;
    const pending = { ...saved.group, review: 'changed', writes: { allowed: 2, pending: 1 } };
    expect(read({ ...saved, group: pending }).success).toBe(false);
    // Asked again later, the answer is the group as it is now, which may wait again.
    expect(read({ ...saved, again: true, group: pending }).success).toBe(true);
    expect(read({ ...saved, change: 'remove' }).success).toBe(false);
    expect(read({ ...saved, change: 'remove', group: null }).success).toBe(true);
    expect(read({ ...saved, change: 'create' }).success).toBe(false);
    const made = { ...GROUP_ROWS.livingLights, group: ref('hg', 7), name: 'Bedroom lamps' };
    expect(read({ ...saved, change: 'create', group: made }).success).toBe(true);
  });
});

describe('groups: the Home box’s checks', () => {
  const study = GroupRow.parse(GROUP_ROWS.studyPower);
  const living = GroupRow.parse(GROUP_ROWS.livingLights);
  const garden = GroupRow.parse(GROUP_ROWS.gardenLights);
  const writable = new Set([
    'bedroom-left-lamp.on',
    'bedroom-right-lamp.on',
    'living-shelf-light.on',
    ...GROUP_MEMBERS.livingLights.map((m) => m.value),
  ]);
  const box = (changed: Partial<GroupPreviewBox> = {}): GroupPreviewBox => ({
    revision: 52,
    record: 'ok',
    group: study,
    members: [],
    value: (v) => (writable.has(v) ? 'writes' : v === 'hall-motion.motion' ? 'reads' : 'unknown'),
    nameTaken: () => false,
    wordTaken: () => false,
    local: 2,
    inUse: { writes: false, reads: false },
    ...changed,
  });
  const preview = (input: unknown) => GroupsInput.parse(input) as GroupPreviewInput;
  const check = (input: unknown, changed: Partial<GroupPreviewBox> = {}) =>
    groupPreviewCheck(preview(input), box(changed));
  const no = (why: string) => ({ do: 'refuse', why });
  const ok = { do: 'preview' };

  it('checks an approval in order, and approves only a group that changed', () => {
    const input = GROUP_EXAMPLES.approvePreview.input;
    expect(check(input)).toEqual(ok);
    expect(check({ ...input, revision: 53 })).toEqual(no('stale'));
    expect(check(input, { record: 'unreadable' })).toEqual(no('unreadable'));
    expect(check(input, { group: null })).toEqual(no('unknown_ref'));
    expect(check(input, { group: living })).toEqual(no('unknown_ref'));
    expect(check(input, { group: { ...study, version: 4 } })).toEqual(no('stale'));
    expect(
      check(input, { group: GroupRow.parse({ ...GROUP_ROWS.outdoorTemp, group: study.group, version: 3 }) }),
    ).toEqual(no('nothing_to_review'));
  });

  it('changes and removes only local groups, and never one still in use', () => {
    const edit = {
      action: 'preview',
      revision: 52,
      change: { kind: 'edit', group: study.group, version: 3, name: 'Desk' },
    };
    expect(check(edit)).toEqual(no('not_local'));
    const remove = GROUP_EXAMPLES.removePreview.input;
    expect(check(remove, { group: garden })).toEqual(ok);
    expect(check(remove, { group: garden, inUse: { writes: true, reads: false } })).toEqual(no('in_use'));
    expect(check(remove, { group: garden, inUse: { writes: false, reads: true } })).toEqual(no('in_use'));
    expect(check({ ...remove, change: { ...remove.change, group: study.group, version: 3 } })).toEqual(
      no('not_local'),
    );
  });

  it('adds only values Home may write now, once each, up to the most a group holds', () => {
    const create = GROUP_EXAMPLES.createPreview.input;
    expect(check(create, { group: null })).toEqual(ok);
    // A group is made from scratch even while the review record can't be read: it reviews itself.
    expect(check(create, { group: null, record: 'unreadable' })).toEqual(ok);
    const withMembers = (members: string[]) => ({ ...create, change: { ...create.change, members } });
    expect(check(withMembers(['bedroom-left-lamp.on', 'bedroom-lamp.on']))).toEqual(no('unknown_ref'));
    expect(check(withMembers(['bedroom-left-lamp.on', 'hall-motion.motion']))).toEqual(no('not_writable'));
    expect(check(create, { local: LOCAL_GROUPS_MAX })).toEqual(no('full'));
    expect(check(create, { nameTaken: (name) => name === 'Bedroom lamps' })).toEqual(no('name_taken'));
    expect(check(create, { wordTaken: (word) => word === 'bedroom-lamps-on' })).toEqual(no('word_taken'));

    const livingNow = GROUP_MEMBERS.livingLights.map((m) => m.value);
    const inLiving = { group: living, members: livingNow };
    const edit = GROUP_EXAMPLES.editPreview.input;
    expect(check(edit, inLiving)).toEqual(ok);
    const change = (c: Record<string, unknown>) => ({ ...edit, change: { ...edit.change, ...c } });
    expect(check(change({ add: ['living-ceiling.on'] }), inLiving)).toEqual(no('already_member'));
    expect(check(change({ add: [], remove: ['living-shelf-light.on'] }), inLiving)).toEqual(no('not_member'));
    expect(check(change({ add: [], remove: livingNow }), inLiving)).toEqual(no('empty'));
    const many = Array.from({ length: LOCAL_GROUP_MEMBERS_MAX }, (_, i) => `lamp-${i}.on`);
    const plenty = { ...inLiving, value: () => 'writes' as const };
    expect(check(change({ add: many.slice(0, LOCAL_GROUP_MEMBERS_MAX - 3), reads: null }), plenty)).toEqual(
      ok,
    );
    expect(check(change({ add: many.slice(0, LOCAL_GROUP_MEMBERS_MAX - 2), reads: null }), plenty)).toEqual(
      no('full'),
    );
    // The any-on reading the living room keeps has at most sixteen inputs.
    expect(check(change({ add: many.slice(0, 14) }), plenty)).toEqual(no('no_reading'));
    expect(check(change({ add: [], remove: livingNow.slice(1) }), inLiving)).toEqual(no('no_reading'));
  });

  it('keeps a reading enabled rules read, and a name and word another group or helper has', () => {
    const edit = GROUP_EXAMPLES.editPreview.input;
    const inLiving = { group: living, members: GROUP_MEMBERS.livingLights.map((m) => m.value) };
    const change = (c: Record<string, unknown>) => ({ ...edit, change: { ...edit.change, ...c } });
    const readers = { ...inLiving, inUse: { writes: false, reads: true } };
    expect(check(change({ reads: null }), readers)).toEqual(no('in_use'));
    expect(check(change({ reads: { op: 'any_on', helper: 'living-on' } }), readers)).toEqual(no('in_use'));
    expect(check(change({ reads: { op: 'all_on', helper: 'living-lights-on' } }), readers)).toEqual(ok);
    expect(check(change({ reads: null }), inLiving)).toEqual(ok);
    expect(check(change({ name: 'Lounge' }), { ...inLiving, nameTaken: (n) => n === 'Lounge' })).toEqual(
      no('name_taken'),
    );
    const taken = { ...inLiving, wordTaken: (w: string) => w === 'living-on' || w === 'living-lights-on' };
    expect(check(change({ reads: { op: 'any_on', helper: 'living-on' } }), taken)).toEqual(no('word_taken'));
    // Its own word isn't someone else's.
    expect(check(change({ reads: { op: 'all_on', helper: 'living-lights-on' } }), taken)).toEqual(ok);
  });

  it('checks a confirmation in order, bound to the group’s exact version and members', () => {
    const expires = NOW + GROUP_CONFIRM_SECONDS * 1000;
    const input = { confirm: GROUP_TOKENS.studyApprove, request: 'rq_study_lock_1' };
    const bound = 'study-power v3: study-lock.on pending, study-fan.on allowed, study-desk-lamp.on allowed';
    const pending = { confirm: GROUP_TOKENS.studyApprove, person: 'hp_mara', revision: 52, expires, bound };
    const state = { now: NOW, revision: 52, person: 'hp_mara', pending, earlier: null, bound };
    expect(groupConfirmCheck(input, state)).toEqual({ do: 'apply' });
    expect(
      groupConfirmCheck(input, {
        ...state,
        revision: 53,
        pending: null,
        earlier: GROUP_TOKENS.studyApprove,
        bound: 'later',
      }),
    ).toEqual({
      do: 'again',
    });
    expect(groupConfirmCheck(input, { ...state, earlier: GROUP_TOKENS.hallApprove })).toEqual(
      no('request_reused'),
    );
    expect(groupConfirmCheck({ ...input, request: 'rq_study_lock_2' }, { ...state, pending: null })).toEqual(
      no('unknown_confirm'),
    );
    expect(groupConfirmCheck(input, { ...state, person: 'hp_ines' })).toEqual(no('unknown_confirm'));
    expect(groupConfirmCheck(input, { ...state, now: expires })).toEqual(no('expired'));
    expect(groupConfirmCheck(input, { ...state, revision: 53 })).toEqual(no('stale'));
    // Another lock joined since the preview, at the same revision: the owner previews again.
    expect(groupConfirmCheck(input, { ...state, bound: `${bound}, study-safe.on pending` })).toEqual(
      no('stale'),
    );
  });
});

describe('groups: what an app shows', () => {
  const summary = GROUP_EXAMPLES.summary.output;

  it('shows nothing new below 2.26, and nothing but to the owner at home or on the box’s own Link', () => {
    expect(groupsView(before, summary, NOW, owner)).toEqual({ view: 'older' });
    expect(groupsView(HOME_GROUPS_MINOR, summary, NOW, owner)).toEqual({
      view: 'shown',
      summary: GROUPS_SUMMARY,
      current: true,
      choose: true,
    });
    for (const role of ['admin', 'member'] as const)
      expect(groupsView(HOME_GROUPS_MINOR, summary, NOW, { ...owner, role })).toEqual({
        view: 'unavailable',
      });
    expect(groupsView(HOME_GROUPS_MINOR, summary, NOW, { ...owner, route: 'whombat' })).toEqual({
      view: 'unavailable',
    });
    expect(groupsView(HOME_GROUPS_MINOR, { status: 'summary' }, NOW, owner)).toEqual({ view: 'unavailable' });
    expect(groupsView(HOME_GROUPS_MINOR, summary, Date.parse('2026-12-17T09:00:00+01:00'), owner)).toEqual({
      view: 'unavailable',
    });
    expect(groupsView(HOME_GROUPS_MINOR, GROUP_EXAMPLES.confirm.output, NOW, owner)).toMatchObject({
      view: 'shown',
    });
  });

  it('offers choices only while connected and current', () => {
    const offline = groupsView(HOME_GROUPS_MINOR, summary, NOW, { ...owner, connected: false });
    expect(offline).toMatchObject({ view: 'shown', current: false, choose: false });
    const late = groupsView(HOME_GROUPS_MINOR, summary, NOW + 10 * 60 * 1000, owner);
    expect(late).toMatchObject({ view: 'shown', current: false, choose: false });
  });

  it('sends a held preview back once, to its own box, while it holds', () => {
    const held = {
      box: 'linden-lane',
      confirm: GROUP_TOKENS.studyApprove,
      expires: '2026-12-17T10:05:00+01:00',
    };
    expect(groupsConfirmInput(held, { box: 'linden-lane' }, NOW, 'rq_study_lock_1')).toEqual({
      action: 'confirm',
      confirm: GROUP_TOKENS.studyApprove,
      request: 'rq_study_lock_1',
    });
    expect(groupsConfirmInput(held, { box: 'another-home' }, NOW, 'rq_study_lock_1')).toBeNull();
    expect(
      groupsConfirmInput(held, { box: 'linden-lane' }, Date.parse(held.expires), 'rq_study_lock_1'),
    ).toBeNull();
    expect(groupsConfirmInput(held, { box: 'linden-lane' }, NOW, 'short')).toBeNull();
    expect(
      groupsConfirmInput({ ...held, confirm: 'yes' }, { box: 'linden-lane' }, NOW, 'rq_study_lock_1'),
    ).toBeNull();
    expect(groupsConfirmInput(null, { box: 'linden-lane' }, NOW, 'rq_study_lock_1')).toBeNull();
  });
});
