import type { DeviceRow } from '@whombat/home-api';
import type { AccessTestInput, HomeCallInput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import type { FakeAccessSetup } from '../homeBox/fakeAccess';
import { accessPeopleRows, accessPersonSet, accessScreenRows } from './accessRights';
import {
  ACCESS_NEW_DRAFT,
  type AccessDraft,
  type AccessSetupAnswer,
  type AccessTesting,
  accessAutoCloseNeeds,
  accessAutomationsNeed,
  accessDraftFrom,
  accessDraftOf,
  accessDraftWith,
  accessFlipped,
  accessIssueAt,
  accessMissing,
  accessNotDriven,
  accessOutputChoices,
  accessSenseChoices,
  accessSenseNote,
  accessSensePicked,
  accessSenseSays,
  accessSetupList,
  accessSetupOf,
  accessStepNote,
  accessTestView,
} from './accessSetup';
import { homeAccessWords } from './accessView';
import { createFakeHomeApp, FAKE_GARAGE, FAKE_GATE, FAKE_LOCK } from './fake';

const NOW = new Date('2026-12-10T18:30:00Z');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };
const w = homeAccessWords('en');

async function home(access: FakeAccessSetup = {}) {
  const fake = createFakeHomeApp({ now: () => NOW, access });
  const { call } = fake.session;
  const setup = (await call('access.setup', {})) as AccessSetupAnswer;
  const { rows } = await call('devices', { limit: 200 });
  return { fake, call, setup, rows };
}
const setupOf = (a: AccessSetupAnswer, device: string) => {
  const row = a.points.find((p) => p.device === device);
  if (!row) throw new Error('not there');
  return row.setup;
};
const choice = <T extends { value: string }>(list: readonly T[], value: string): T => {
  const found = list.find((c) => c.value === value);
  if (!found) throw new Error(`no ${value} among ${list.map((c) => c.value).join(' ')}`);
  return found;
};

describe('the form', () => {
  it('chooses nothing for the owner and says what is missing', () => {
    expect(accessMissing(ACCESS_NEW_DRAFT)).toEqual(['name', 'kind', 'drive']);
    expect(accessSetupOf(ACCESS_NEW_DRAFT, 'en')).toBeNull();
    expect(ACCESS_NEW_DRAFT).toMatchObject({ confirm: 'always', automationsMayClose: false });
  });

  it('gives back every saved setup as it was', async () => {
    const { setup } = await home();
    for (const p of setup.points)
      expect(accessSetupOf(accessDraftOf(p.setup), p.setup.lang)).toEqual({ setup: p.setup, issues: [] });
  });

  it('drops what no longer fits another kind', async () => {
    const { setup } = await home();
    const lock = accessDraftWith(accessDraftOf(setupOf(setup, FAKE_GATE)), { kind: 'lock' });
    expect(lock).toMatchObject({ by: null, output: null, opened: null, beam: null, autoCloseSeconds: null });
    // A gate and a garage door are put together the same way.
    expect(accessDraftWith(accessDraftOf(setupOf(setup, FAKE_GATE)), { kind: 'garage' }).output).toBe(
      'gate-relay.on',
    );
  });

  it('starts from what Home guessed, and is saved with it', async () => {
    const { call, setup } = await home({ story: 'suggestions' });
    const guess = setup.suggestions[0];
    if (!guess) throw new Error('no guess');
    const made = accessSetupOf(accessDraftFrom(guess), 'en');
    if (!made?.setup) throw new Error('not whole');
    const said = await call('access.setup.save', {
      revision: setup.revision,
      device: null,
      setup: made.setup,
      suggestion: guess.id,
      check: false,
    });
    expect(said).toMatchObject({ status: 'saved', ready: false });
    expect(((await call('access.setup', {})) as AccessSetupAnswer).suggestions).toEqual([]);
  });

  it('needs both ends before one button may close it by itself', async () => {
    const { setup } = await home();
    const gate = accessDraftOf(setupOf(setup, FAKE_GATE));
    expect(accessAutoCloseNeeds(gate, w)).toBeNull();
    expect(accessAutoCloseNeeds({ ...gate, opened: null }, w)).toBe(w.setup.autoCloseNeedsBoth);
    expect(accessAutoCloseNeeds({ ...gate, beam: null }, w)).toBe(w.setup.autoCloseNeeds);
    const made = accessSetupOf({ ...gate, opened: null }, 'en');
    expect(made?.setup).toBeNull();
    expect(accessIssueAt(made?.issues ?? [], 'autoCloseSeconds', o)).toBe(w.setup.issue.needs_opened);
  });
});

describe('what can be chosen', () => {
  const values = (list: readonly { value: string }[]) => list.map((c) => c.value);

  it('offers a free relay, and one that another door has only to that door', async () => {
    const { rows } = await home();
    const fresh = values(accessOutputChoices(rows, 'toggle', null, o));
    expect(fresh).toContain('side-relay.on');
    expect(fresh).not.toContain('gate-relay.on');
    expect(values(accessOutputChoices(rows, 'toggle', FAKE_GATE, o))).toContain('gate-relay.on');
  });

  it('offers a motor for a motor and a lock for a lock, never a lamp or a door itself', async () => {
    const { rows } = await home({ story: 'none' });
    expect(values(accessOutputChoices(rows, 'motor', null, o))).toContain('garage-cover.position');
    expect(values(accessOutputChoices(rows, 'lock', null, o))).toEqual(['door-lock.lock']);
    const relays = values(accessOutputChoices(rows, 'toggle', null, o));
    expect(relays.some((v) => v.startsWith('kitchen-ceiling'))).toBe(false);
    const { rows: withDoors } = await home();
    for (const by of ['toggle', 'motor', 'lock'] as const)
      for (const own of [null, FAKE_GATE, FAKE_GARAGE, FAKE_LOCK])
        expect(
          values(accessOutputChoices(withDoors, by, own, o)).some((v) =>
            v.startsWith(`${own ?? FAKE_GATE}.`),
          ),
        ).toBe(false);
  });

  it('shows what a contact says now, and turns with the reading it means', async () => {
    const { rows } = await home({ story: 'none' });
    const contact = choice(accessSenseChoices(rows, 'closed', null, o), 'side-contact.open');
    expect(contact.now).toBe('Closed');
    const sense = accessSensePicked(contact, 'closed');
    expect(sense).toEqual({ value: 'side-contact.open', when: false });
    expect(accessSenseSays(sense, rows)).toBe(true);
    expect(accessSenseSays({ ...sense, when: true }, rows)).toBe(false);
    const beam = choice(accessSenseChoices(rows, 'beam', null, o), 'gate-beam.on');
    expect(accessSensePicked(beam, 'beam').when).toBe(true);
    // A relay that can be switched tells nothing about the door.
    expect(values(accessSenseChoices(rows, 'closed', null, o))).not.toContain('side-relay.on');
  });

  it('says nothing for a contact that says nothing', () => {
    expect(accessSenseSays({ value: 'gone.open', when: true }, [] as DeviceRow[])).toBeNull();
  });
});

describe('what the owner reads', () => {
  it('says plainly that Home doesn’t move it yet', async () => {
    const { setup } = await home({ story: 'rehearsal' });
    expect(accessNotDriven(setup.drives, o)).toBe(w.setup.notDriven.all);
    expect(accessNotDriven({ gates: true, locks: false }, o)).toBe(w.setup.notDriven.locks);
    expect(accessNotDriven({ gates: true, locks: true }, o)).toBeNull();
    expect(accessSetupList(setup, o)[0]?.needs).toBe(w.line.rehearsal);
  });

  it('says which one waits for its test', async () => {
    const { setup } = await home({ story: 'untested' });
    expect(accessSetupList(setup, o).map((r) => r.needs)).toEqual([
      w.setup.needs.test,
      null,
      w.setup.needs.test_after_change,
    ]);
  });
});

describe('the guided test', () => {
  async function start(access: FakeAccessSetup, device: string) {
    const h = await home(access);
    const test = (input: AccessTestInput) => h.call('access.setup.test', input);
    const said = (await test({ step: 'start', revision: h.setup.revision, device })) as AccessTesting;
    return { ...h, test, said, own: setupOf(h.setup, device) };
  }

  it('sees each contact both ways, then has Home press, then asks what it did', async () => {
    const { test, said, own } = await start({ story: 'untested' }, FAKE_GATE);
    let now = said;
    const steps: string[] = [];
    for (let i = 0; i < 40; i++) {
      const view = accessTestView(now, own, true, o);
      if (steps.at(-1) !== view.now.text) steps.push(view.now.text);
      if (view.now.step === 'finish') break;
      const id = { test: now.test };
      now = (await test(
        view.now.step === 'see'
          ? { step: 'look', ...id }
          : view.now.step === 'press'
            ? { step: 'press', ...id, action: 'press', request: `press-${i}00000000` }
            : { step: 'moved', ...id, saw: 'opened' },
      )) as AccessTesting;
    }
    expect(steps).toEqual([
      w.testing.see.closedYes,
      w.testing.see.closedNo,
      w.testing.see.openedYes,
      w.testing.see.openedNo,
      w.testing.see.beamYes,
      w.testing.see.beamNo,
      w.testing.press,
      w.testing.whatHappened,
      w.testing.finishLine,
    ]);
    expect(accessTestView(now, own, true, o).travel).toContain('22 s');
    expect(await test({ step: 'finish', test: now.test })).toMatchObject({ status: 'done' });
  });

  it('offers to turn a contact around only while it says the opposite', async () => {
    const { said, own } = await start({ story: 'untested' }, FAKE_GATE);
    const opposite = accessTestView(said, own, true, o).now;
    expect(opposite).toMatchObject({ step: 'see', flip: 'closed' });
    const right = { ...said, senses: said.senses.map((s) => ({ ...s, says: true })) };
    expect(accessTestView(right, own, true, o).now).toMatchObject({ flip: null });
    expect(accessFlipped(own, 'closed')?.closed).toEqual({ value: 'gate-closed.open', when: true });
  });

  it('has nothing to press while Home doesn’t move it yet', async () => {
    const { said, own } = await start({ story: 'rehearsal' }, FAKE_GARAGE);
    const seen = { ...said, needs: said.needs.filter((n) => n.need === 'press') };
    expect(accessTestView(seen, own, false, o).now).toEqual({ step: 'no_press', text: w.testing.noPress });
  });
});

describe('who may open it', () => {
  it('shows a right that ended as none, with why', async () => {
    const { call } = await home({ story: 'noRight' });
    const rights = await call('access.rights', { device: FAKE_GATE });
    if (rights.status !== 'rights') throw new Error('refused');
    const rows = accessPeopleRows(rights, o);
    expect(rows.find((r) => r.name.startsWith('Teo'))).toMatchObject({ from: 'no', ended: true });
    expect(rows.find((r) => r.name.startsWith('Teo'))?.line).toMatch(/^Ended /);
    expect(accessScreenRows(rights, o).map((s) => [s.right.open, s.canHold])).toEqual([
      ['unlocked', true],
      ['never', false],
    ]);
  });

  it('gives and takes a right for some days', async () => {
    const { call } = await home();
    const rights = await call('access.rights', { device: FAKE_GATE });
    if (rights.status !== 'rights') throw new Error('refused');
    const ines = rights.people.find((p) => p.right === null);
    if (!ines) throw new Error('everyone has one');
    const given = await call('access.rights.set', accessPersonSet(rights, ines.person, 'home', 7));
    if (given.status !== 'rights') throw new Error('refused');
    expect(accessPeopleRows(given, o).find((r) => r.person === ines.person)).toMatchObject({
      from: 'home',
      line: expect.stringContaining('17 December'),
    });
    const input: HomeCallInput<'access.rights.set'> = accessPersonSet(given, ines.person, 'no', null);
    expect(input.set).toMatchObject({ right: null });
  });
});

it('keeps the draft’s own type whole', () => {
  const d: AccessDraft = accessDraftWith(ACCESS_NEW_DRAFT, { kind: 'gate', name: 'Side gate' });
  expect(accessMissing(accessDraftWith(d, { by: 'toggle' }))).toEqual(['output']);
});

describe('what isn’t there', () => {
  it('says beside each field what Home can’t do without it', async () => {
    const { setup } = await home({ story: 'bare' });
    const gate = accessDraftOf(setupOf(setup, FAKE_GATE));
    expect(accessSenseNote(gate, 'beam', w)).toBe(w.setup.noBeam);
    expect(accessSenseNote(gate, 'opened', w)).toBe(w.setup.noDirection);
    expect(accessSenseNote(gate, 'closed', w)).toBeNull();
    expect(accessSenseNote({ ...gate, by: 'buttons' }, 'opened', w)).toBeNull();
    expect(accessAutomationsNeed(gate, w)).toBe(w.setup.automationsNeedBeam);
    expect(accessAutomationsNeed({ ...gate, automationsMayClose: false }, w)).toBeNull();
    expect(accessAutomationsNeed({ ...gate, kind: 'lock' }, w)).toBeNull();
  });

  it('says at an automation’s step why Home won’t close it', async () => {
    const { setup } = await home({ story: 'bare' });
    const gate = setupOf(setup, FAKE_GATE);
    const beam = { value: 'gate-beam.on', when: true };
    expect(accessStepNote('close', gate, w)).toBe(w.setup.automationsNeedBeam);
    expect(accessStepNote('close', { ...gate, beam }, w)).toBe(w.setup.noDirection);
    expect(
      accessStepNote('close', { ...gate, beam, opened: { value: 'gate-end.open', when: false } }, w),
    ).toBeNull();
    expect(accessStepNote('close', { ...gate, automationsMayClose: false }, w)).toBe(
      w.automation.mayNotClose,
    );
    expect(accessStepNote('close', undefined, w)).toBeNull();
  });

  it('names a sensor that can be switched and a motor that can’t be stopped', () => {
    const issues = [
      { at: 'beam', code: 'wrong_reading' },
      { at: 'closed', code: 'wrong_reading' },
      { at: 'drive', code: 'not_writable' },
    ] as const;
    expect(accessIssueAt(issues, 'beam', o)).toBe(w.setup.beamSwitched);
    expect(accessIssueAt(issues, 'closed', o)).toBe(w.setup.issue.wrong_reading);
    expect(accessIssueAt(issues, 'drive', o, 'motor')).toBe(w.setup.motorNoStop);
    expect(accessIssueAt(issues, 'drive', o, 'toggle')).toBe(w.setup.issue.not_writable);
  });
});
