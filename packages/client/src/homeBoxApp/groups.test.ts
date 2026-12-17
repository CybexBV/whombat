/**
 * Groups in the apps (Home API 2.26), from the contract's example home: who sees them, a rebuilt motion group whose
 * stale sensor stays listed and whose new sensor needs no permission, a lock that joined the study's power group and
 * waits for the owner before anything writes it, a fan that moved room, a kitchen spot that left and is written no more,
 * and a group made from scratch. A preview that would let anything write more than it says is never offered.
 */
import {
  type GroupPreview,
  type GroupRow,
  type GroupsOutput,
  GroupsOutput as GroupsOutputSchema,
  groupPreviewHolds,
} from '@whombat/home-api/v2';
import {
  GROUP_EXAMPLES,
  GROUP_MEMBERS,
  GROUP_REFS,
  GROUP_ROWS,
  GROUPS_SUMMARY,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  homeGroupApproveChange,
  homeGroupCandidates,
  homeGroupCandidatesFound,
  homeGroupCreateChange,
  homeGroupDetailView,
  homeGroupDraft,
  homeGroupEditChange,
  homeGroupHelperWord,
  homeGroupPreviewView,
  homeGroupRemoveChange,
  homeGroupRowView,
  homeGroupSavedText,
  homeGroupsAccess,
  homeGroupsListInput,
  homeGroupsPreviewInput,
  homeGroupsReadOnlyText,
  homeGroupsShown,
  homeGroupsSummaryView,
  homeGroupsUnavailableText,
  homeGroupsWords,
} from './groups';

const V26 = { major: 2, minor: 26 } as const;
const NOW = Date.parse('2026-12-17T10:00:30+01:00');
const o = { locale: 'en', now: new Date(NOW), timeZone: 'Europe/Amsterdam' } as const;
const nl = { ...o, locale: 'nl-NL' } as const;
const rooms = new Map([
  ['study', 'Study'],
  ['guest-room', 'Guest room'],
  ['hall', 'Hall'],
  ['landing', 'Landing'],
  ['kitchen', 'Kitchen'],
  ['living-room', 'Living room'],
  ['bedroom', 'Bedroom'],
  ['garden', 'Garden'],
]);
const summaryOut = GROUP_EXAMPLES.summary.output as unknown as GroupsOutput;
const detailOf = (out: unknown) =>
  GroupsOutputSchema.parse(out) as Extract<GroupsOutput, { status: 'group' }>;
const previewOf = (out: unknown) => GroupsOutputSchema.parse(out) as GroupPreview;
const row = (r: unknown) => r as GroupRow;

describe('who sees groups', () => {
  const owner = { role: 'owner', route: 'home_network', connected: true } as const;

  it('shows nothing new below 2.26', () => {
    expect(homeGroupsAccess({ major: 2, minor: 25 }, summaryOut, NOW, owner)).toEqual({ view: 'older' });
    expect(homeGroupsShown({ api: { major: 2, minor: 25 }, role: 'owner', route: 'home_network' })).toBe(
      false,
    );
  });

  it('is the owner’s alone, and never through a Whombat', () => {
    for (const role of ['admin', 'member', null] as const)
      expect(homeGroupsAccess(V26, summaryOut, NOW, { ...owner, role })).toEqual({
        view: 'unavailable',
        why: 'owner',
      });
    expect(homeGroupsAccess(V26, summaryOut, NOW, { ...owner, route: 'whombat' })).toEqual({
      view: 'unavailable',
      why: 'route',
    });
    expect(homeGroupsShown({ api: V26, role: 'admin', route: 'home_network' })).toBe(false);
    expect(homeGroupsShown({ api: V26, role: 'owner', route: 'whombat' })).toBe(false);
    expect(homeGroupsShown({ api: V26, role: 'owner', route: 'own_link' })).toBe(true);
    // A non-owner hears nothing at all; the owner on a relay hears where it opens.
    expect(homeGroupsUnavailableText('owner', o)).toBeNull();
    expect(homeGroupsUnavailableText('route', o)).toContain('Link');
  });

  it('lets the owner change only while connected and current', () => {
    const fresh = homeGroupsAccess(V26, summaryOut, NOW, owner);
    expect(fresh).toMatchObject({ view: 'groups', current: true, choose: true, readOnly: null });
    const offline = homeGroupsAccess(V26, summaryOut, NOW, { ...owner, connected: false });
    expect(offline).toMatchObject({ view: 'groups', choose: false, readOnly: 'offline' });
    if (offline.view === 'groups') expect(homeGroupsReadOnlyText(offline, o)).toContain('Offline');
    const late = homeGroupsAccess(V26, summaryOut, NOW + 3 * 60_000, owner);
    expect(late).toMatchObject({ view: 'groups', choose: false, readOnly: 'stale' });
  });

  it('refuses an answer from this device’s future or one that doesn’t read', () => {
    expect(
      homeGroupsAccess(V26, summaryOut, NOW - 60 * 60_000, {
        role: 'owner',
        route: 'own_link',
        connected: true,
      }),
    ).toEqual({ view: 'unavailable', why: 'future' });
    expect(
      homeGroupsAccess(V26, { status: 'summary', summary: { revision: 1 } }, NOW, {
        role: 'owner',
        route: 'own_link',
        connected: true,
      }),
    ).toEqual({ view: 'unavailable', why: 'answer' });
  });
});

describe('the summary and the list', () => {
  it('counts what waits, and warns while the review record can’t be read', () => {
    const v = homeGroupsSummaryView(GROUPS_SUMMARY as never, o);
    expect(v.total).toBe(6);
    expect(v.waiting).toBe(3);
    expect(v.counts.map((c) => c.key)).toEqual(['waiting', 'pending', 'unmatched']);
    expect(v.unreadable).toBeNull();
    const broken = homeGroupsSummaryView({ ...GROUPS_SUMMARY, record: 'unreadable' } as never, o);
    expect(broken.unreadable).toBe(homeGroupsWords('en').record);
  });

  it('narrows the list, never widens it', () => {
    expect(homeGroupsListInput('attention')).toMatchObject({ action: 'groups', attention: true });
    expect(homeGroupsListInput('local')).toMatchObject({ action: 'groups', source: 'local' });
    expect(homeGroupsListInput('all')).not.toHaveProperty('attention');
    expect(homeGroupsListInput('all', 'c_next')).toMatchObject({ after: 'c_next' });
  });
});

describe('a rebuilt motion group', () => {
  const detail = detailOf(GROUP_EXAMPLES.motion.output);
  const v = homeGroupDetailView(detail, { ...o, rooms });

  it('keeps a sensor that reports nothing listed, and reads it as reviewed', () => {
    const landing = v.members.find((m) => m.name === 'Landing motion');
    expect(landing).toMatchObject({ write: 'reads', problem: 'Reports nothing now', change: null });
    // A stale sensor never broadens or narrows anything: the reading stays as reviewed until the owner approves.
    const r = homeGroupRowView(row(GROUP_ROWS.hallMotion), { ...o, rooms });
    expect(r.reads).toContain('helper.hall-motion');
    expect(r.reads).toContain('approve');
    expect(r.attention).toBe(true);
  });

  it('shows the new sensor as joined and sends nothing through the group', () => {
    expect(v.members.find((m) => m.name === 'Porch motion')).toMatchObject({
      change: 'Joined',
      write: 'reads',
      notes: ['Through 1 nested group'],
    });
    expect(v.effects).toEqual([]);
    expect(v.noEffects).not.toBeNull();
  });

  it('previews approval as a new reading for the rule that reads it, with no write gained', () => {
    const p = homeGroupPreviewView(previewOf(GROUP_EXAMPLES.motionPreview.output), 'Hall motion', {
      ...o,
      rooms,
    });
    expect(p.holdsUp).toBe(true);
    expect(p.writes).toEqual([homeGroupsWords('en').preview.noWrites]);
    expect(p.rules).toEqual([expect.objectContaining({ effect: 'reads_changed', tone: 'plain' })]);
    expect(p.nothingBroadens).toBeNull();
    expect(p.helper).toContain('helper.hall-motion');
  });
});

describe('a room changed, a lock added, a light removed', () => {
  it('waits for the owner before anything writes the new lock, and says the fan moved', () => {
    const detail = detailOf(GROUP_EXAMPLES.group.output);
    const v = homeGroupDetailView(detail, { ...o, rooms });
    expect(v.members.find((m) => m.name === 'Study lock')).toMatchObject({
      write: 'pending',
      writeText: 'Waits for your review',
      change: 'Joined',
      tone: 'warn',
    });
    expect(v.members.find((m) => m.name === 'Study fan')).toMatchObject({
      change: 'Moved from Study',
      room: 'Guest room',
      write: 'allowed',
    });
    expect(v.effects[0]).toMatchObject({ action: 'power', pending: true });
    expect(v.next).toEqual([{ action: 'approve', kind: 'approve', label: 'Review the change' }]);
    const r = homeGroupRowView(row(GROUP_ROWS.studyPower), { ...o, rooms });
    expect(r.writes).toContain('2 members');
    expect(r.pending).toContain('1 more waits');
    expect(r.changes).toBe('1 joined · 1 moved room');
  });

  it('previews approving the lock with the night rule held, and says nothing writes more by itself', () => {
    const p = homeGroupPreviewView(previewOf(GROUP_EXAMPLES.approvePreview.output), 'Study power', {
      ...o,
      rooms,
    });
    expect(p.holdsUp).toBe(true);
    expect(p.title).toBe('Approve the change to Study power');
    expect(p.members.find((m) => m.name === 'Study lock')).toMatchObject({ gains: true, loses: false });
    expect(p.writes).toEqual(['Home writes 1 more member through this group.']);
    expect(p.rules).toEqual([
      expect.objectContaining({ name: 'Study off at night', effect: 'held', tone: 'warn' }),
    ]);
    expect(p.nothingBroadens).not.toBeNull();
    expect(p.holds).toContain('10:05');
    expect(p.confirm).toBe('Approve');
  });

  it('shows the kitchen spot as gone and written no more', () => {
    const members = GROUP_MEMBERS.kitchenArea.map((m) => m as never);
    const v = homeGroupDetailView(
      detailOf({
        status: 'group',
        revision: 52,
        group: GROUP_ROWS.kitchenArea,
        members,
        membersMore: 0,
        effects: [{ action: 'power', reaches: 2, pending: 0, rules: 2, scenes: 0 }],
        rules: [],
        rulesMore: 2,
        next: [],
      }),
      { ...o, rooms },
    );
    expect(v.members.find((m) => m.name === 'Kitchen spot')).toMatchObject({
      change: 'Left',
      write: 'none',
      writeText: 'Not used',
    });
    expect(v.rulesMore).toBe('2 more automations');
  });

  it('never offers a preview that lets a pending member be written by an edit', () => {
    const forged = {
      ...previewOf(GROUP_EXAMPLES.editPreview.output),
      members: [
        {
          value: 'living-ceiling.on',
          name: 'Living ceiling',
          room: 'living-room',
          change: 'kept',
          before: 'pending',
          after: 'allowed',
        },
      ],
    } as GroupPreview;
    expect(groupPreviewHolds(forged)).toBe(false);
    expect(homeGroupPreviewView(forged, 'Living room lights', o).holdsUp).toBe(false);
  });
});

describe('a group made from scratch, changed and removed', () => {
  const choices = {
    rooms: [
      {
        id: 'bedroom',
        name: 'Bedroom',
        devices: [
          {
            id: 'bedroom-left-lamp',
            name: 'Left lamp',
            room: 'bedroom',
            values: [
              {
                id: 'bedroom-left-lamp.on',
                device: 'bedroom-left-lamp',
                word: 'on',
                name: 'Left lamp',
                deviceName: 'Left lamp',
                reading: null,
                range: null,
                writable: true,
              },
              {
                id: 'bedroom-left-lamp.power',
                device: 'bedroom-left-lamp',
                word: 'power',
                name: 'Power',
                deviceName: 'Left lamp',
                reading: null,
                range: null,
                writable: false,
              },
            ],
          },
          {
            id: 'bedroom-right-lamp',
            name: 'Right lamp',
            room: 'bedroom',
            values: [
              {
                id: 'bedroom-right-lamp.on',
                device: 'bedroom-right-lamp',
                word: 'on',
                name: 'Right lamp',
                deviceName: 'Right lamp',
                reading: null,
                range: null,
                writable: true,
              },
            ],
          },
        ],
      },
      {
        id: null,
        name: null,
        devices: [
          {
            id: 'helper',
            name: 'Helpers',
            room: null,
            values: [
              {
                id: 'helper.away',
                device: 'helper',
                word: 'away',
                name: 'Away',
                deviceName: 'Helpers',
                reading: null,
                range: null,
                writable: true,
              },
            ],
          },
        ],
      },
    ],
  } as never;

  it('offers only outputs Home may write, never a helper or a reading', () => {
    const c = homeGroupCandidates(choices, o);
    expect(c.map((x) => x.value)).toEqual(['bedroom-left-lamp.on', 'bedroom-right-lamp.on']);
    expect(c[0]).toMatchObject({ roomName: 'Bedroom', name: 'Left lamp' });
    expect(homeGroupCandidatesFound(c, 'RIGHT').map((x) => x.value)).toEqual(['bedroom-right-lamp.on']);
    expect(homeGroupCandidatesFound(c, 'bedroom')).toHaveLength(2);
  });

  it('makes a group with an any-on reading as the contract takes it', () => {
    const draft = {
      ...homeGroupDraft(),
      name: ' Bedroom lamps ',
      room: 'bedroom',
      members: ['bedroom-left-lamp.on', 'bedroom-right-lamp.on'],
      reading: 'any_on' as const,
      word: homeGroupHelperWord('Bedroom lamps'),
    };
    const made = homeGroupCreateChange(draft);
    expect(made).toEqual({
      ok: true,
      change: GROUP_EXAMPLES.createPreview.input.change,
    });
    if (!made.ok) return;
    expect(homeGroupsPreviewInput(52, made.change)).toEqual(GROUP_EXAMPLES.createPreview.input);
    const p = homeGroupPreviewView(previewOf(GROUP_EXAMPLES.createPreview.output), 'Bedroom lamps', {
      ...o,
      rooms,
    });
    expect(p.holdsUp).toBe(true);
    expect(p.title).toBe('Make Bedroom lamps');
    expect(p.helper).toBe('Automations can read it as helper.bedroom-lamps-on.');
    expect(p.noRules).not.toBeNull();
  });

  it('says what stops a draft', () => {
    expect(homeGroupCreateChange({ ...homeGroupDraft(), name: '', members: [] })).toEqual({
      ok: false,
      problems: ['name', 'members'],
    });
    expect(
      homeGroupCreateChange({
        ...homeGroupDraft(),
        name: 'Porch',
        members: ['porch-light.on'],
        reading: 'any_on',
        word: 'Porch On',
      }),
    ).toEqual({ ok: false, problems: ['reading', 'word'] });
    const many = Array.from({ length: 33 }, (_, i) => `lamp-${i}.on`);
    expect(homeGroupCreateChange({ ...homeGroupDraft(), name: 'Every light', members: many })).toMatchObject({
      ok: false,
      problems: ['members'],
    });
    expect(homeGroupHelperWord('Één — Zolder!')).toBe('een-zolder-on');
    expect(homeGroupHelperWord('!!!')).toBe('group-on');
  });

  it('sends only what changed when editing, and keeps the reading unless another is chosen', () => {
    const living = row(GROUP_ROWS.livingLights);
    const members = GROUP_MEMBERS.livingLights.map((m) => m.value);
    const start = homeGroupDraft({ row: living, members });
    expect(start).toMatchObject({ reading: 'keep', word: 'living-lights-on' });
    expect(homeGroupEditChange(living, members, start)).toEqual({ ok: false, problems: ['nothing'] });
    const added = homeGroupEditChange(living, members, {
      ...start,
      members: [...members, 'living-shelf-light.on'],
    });
    expect(added).toEqual({ ok: true, change: GROUP_EXAMPLES.editPreview.output.change });
    const narrowed = homeGroupEditChange(living, members, {
      ...start,
      name: 'Living lights',
      members: members.slice(1),
      reading: 'none',
    });
    expect(narrowed).toMatchObject({
      ok: true,
      change: { name: 'Living lights', add: [], remove: ['living-ceiling.on'], reads: null },
    });
  });

  it('approves and removes a group at the version the owner saw', () => {
    expect(homeGroupApproveChange(row(GROUP_ROWS.studyPower))).toEqual(
      GROUP_EXAMPLES.approvePreview.input.change,
    );
    expect(homeGroupRemoveChange(row(GROUP_ROWS.gardenLights))).toEqual(
      GROUP_EXAMPLES.removePreview.input.change,
    );
    const p = homeGroupPreviewView(previewOf(GROUP_EXAMPLES.removePreview.output), 'Garden lights', o);
    expect(p.writes).toEqual(['Home stops writing 2 members through this group.']);
    expect(p.members.every((m) => m.loses)).toBe(true);
  });

  it('says what a saved change did, and the automations it holds', () => {
    const saved = GroupsOutputSchema.parse(GROUP_EXAMPLES.confirm.output) as Extract<
      GroupsOutput,
      { status: 'saved' }
    >;
    expect(homeGroupSavedText(saved, 'Study power', o)).toBe(
      'Approved. Home writes Study power as you saw it. 1 automation is held until someone checks it.',
    );
    expect(homeGroupSavedText({ ...saved, again: true }, 'Study power', o)).toContain('already saved');
  });
});

describe('Dutch', () => {
  it('reads the same rows in Dutch, with the person’s own names untouched', () => {
    const r = homeGroupRowView(row(GROUP_ROWS.studyPower), { ...nl, rooms });
    expect(r.name).toBe('Study power');
    expect(r.sourceText).toBe('Home Assistant-groep');
    expect(r.reviewText).toBe('Gewijzigd');
    const p = homeGroupPreviewView(previewOf(GROUP_EXAMPLES.approvePreview.output), 'Study power', nl);
    expect(p.confirm).toBe('Goedkeuren');
    expect(GROUP_REFS.studyPower).toMatch(/^hg_/);
  });

  it('has every English word in Dutch, with the same holes', () => {
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const walk = (en: unknown, du: unknown, at: string) => {
      if (typeof en === 'string') {
        expect(typeof du, at).toBe('string');
        expect(holes(du as string), at).toEqual(holes(en));
        return;
      }
      if (typeof en === 'function') {
        expect(typeof du, at).toBe('function');
        for (const n of [1, 2]) expect(holes(String((du as (n: number) => string)(n))), at).toBeDefined();
        return;
      }
      for (const [k, v] of Object.entries(en as object))
        walk(v, (du as Record<string, unknown>)[k], `${at}.${k}`);
    };
    walk(homeGroupsWords('en'), homeGroupsWords('nl'), 'homeGroups');
  });
});
