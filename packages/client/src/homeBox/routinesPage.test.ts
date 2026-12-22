/**
 * The one Routines page: long lists fold by room and open for a search or On, what someone opened is kept, what many
 * routines say about Home Assistant is said once, and a Home box below 2.13 keeps its open list and its own words.
 */
import type { RuleRow } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { addFakeManyRoutines } from './fakeManyRoutines';
import {
  HOME_ROUTINES_FOLD_ABOVE,
  homeRoomRulesCount,
  homeRoutineFolded,
  homeRoutinesListView,
  homeRoutineWords,
  homeRuleHaLine,
  homeRuleRowView,
  homeRulesClosing,
  homeRulesWords,
  keepRoutineFolds,
  keptRoutineFolds,
  NO_ROUTINE_FOLDS,
} from './rules';

const now = () => new Date('2026-12-12T22:01:00+01:00');
const o = { now: now(), timeZone: 'Europe/Amsterdam', locale: 'en', minor: 52 };

function whole(story: 'away' | 'still' = 'still'): RuleRow[] {
  const app = createFakeHomeApp({ as: 'owner', now });
  addFakeManyRoutines(app.rules, story);
  return app.rules.rows();
}
const few = () => createFakeHomeApp({ as: 'owner', now }).rules.rows().slice(0, HOME_ROUTINES_FOLD_ABOVE);
const open = (view: ReturnType<typeof homeRoutinesListView>) =>
  view.groups.filter((g) => g.open).map((g) => g.key);

describe('folding by room', () => {
  it('starts folded above twenty routines, with each room’s count, and open at twenty', () => {
    const rules = whole();
    expect(rules).toHaveLength(156);
    const view = homeRoutinesListView(rules, o);
    expect(view.groups.length).toBeGreaterThan(8);
    expect(open(view)).toEqual([]);
    const kitchen = view.groups.find((g) => g.key === 'kitchen');
    const on = kitchen?.rules.filter((r) => r.on).length;
    expect(kitchen?.count).toContain(String(kitchen?.rules.length));
    expect(kitchen?.count).toContain(`${on} on`);

    const twenty = homeRoutinesListView(rules.slice(0, 20), o);
    expect(open(twenty)).toEqual(twenty.groups.map((g) => g.key));
    expect(open(homeRoutinesListView(rules.slice(0, 21), o))).toEqual([]);
  });

  it('opens the rooms a search or On matches, and gives the list back as it was', () => {
    const rules = whole();
    const folds = homeRoutineFolded(NO_ROUTINE_FOLDS, 'garden', true);
    expect(open(homeRoutinesListView(rules, { ...o, folds }))).toEqual(['garden']);

    const search = homeRoutinesListView(rules, { ...o, folds, find: 'study heating' });
    expect(open(search)).toEqual(['study']);
    const on = homeRoutinesListView(rules, { ...o, folds, show: 'on' });
    expect(open(on)).toEqual(on.groups.map((g) => g.key));
    expect(on.groups.every((g) => g.count === `${g.rules.length} on`)).toBe(true);
    // Off is as long as the list, so it stays folded as they left it.
    expect(open(homeRoutinesListView(rules, { ...o, folds, show: 'off' }))).toEqual(['garden']);

    // A group closed while searching is closed for that search only.
    const closed = homeRoutineFolded(folds, 'study', false, { find: 'study heating' });
    expect(open(homeRoutinesListView(rules, { ...o, folds: closed, find: ' Study heating ' }))).toEqual([]);
    expect(open(homeRoutinesListView(rules, { ...o, folds: closed, find: 'study' }))).toEqual(['study']);
    expect(open(homeRoutinesListView(rules, { ...o, folds: closed }))).toEqual(['garden']);
  });

  it('lets a short list be folded too, and keeps what was opened for the home it was in', () => {
    const rules = few();
    const folds = homeRoutineFolded(NO_ROUTINE_FOLDS, 'home', false);
    const view = homeRoutinesListView(rules, { ...o, folds });
    expect(view.groups.find((g) => g.key === 'home')?.open).toBe(false);
    expect(view.groups.filter((g) => g.key !== 'home').every((g) => g.open)).toBe(true);
    const home = {};
    keepRoutineFolds(home, folds);
    expect(keptRoutineFolds(home)).toBe(folds);
    expect(keptRoutineFolds({})).toBe(NO_ROUTINE_FOLDS);
    expect(keptRoutineFolds(null)).toBe(NO_ROUTINE_FOLDS);
  });
});

describe('what routines share about Home Assistant', () => {
  const ha = homeRulesWords('en').ha;

  it('is said once from three routines on, and left off those rows only', () => {
    const rules = whole('away');
    const view = homeRoutinesListView(rules, o);
    expect(view.shared.map((s) => s.text)).toEqual([ha.unknown]);
    const row = rules.find((r) => homeRuleHaLine(r, o) === ha.unknown) as RuleRow;
    expect(homeRuleRowView(row, o).ha).toBe(ha.unknown);
    expect(homeRuleRowView(row, { ...o, haSaid: view.haSaid }).ha).toBeNull();
    // A line of its own stays, and so does what a waiting switch says.
    const taken = {
      ...row,
      on: true,
      takesOver: row.takesOver.map((c) => ({ ...c, state: 'off' as const })),
    };
    expect(homeRuleRowView(taken, { ...o, haSaid: view.haSaid }).ha).not.toBeNull();
    expect(homeRuleRowView(row, { ...o, haSaid: view.haSaid, switching: 'on' }).ha).toBe(ha.switchingOff);
  });

  it('says how many Home Assistant still runs, and gives a search with fewer their line back', () => {
    const rules = whole('still');
    const still = rules.filter((r) => !r.problem && homeRuleHaLine(r, o) === ha.stillRuns);
    const view = homeRoutinesListView(rules, o);
    expect(view.shared.map((s) => s.line)).toEqual(['stillRuns']);
    expect(view.shared[0]?.text).toContain(String(still.length));
    const two = homeRoutinesListView(still.slice(0, 2), o);
    expect(two.shared).toEqual([]);
    expect(two.haSaid.size).toBe(0);
    expect(homeRoutinesListView(still.slice(0, 3), o).shared).toHaveLength(1);
  });
});

describe('a Home box below 2.13', () => {
  it('keeps every group open without a fold, its lines on the rows and its own words', () => {
    const rules = whole('away');
    const old = { ...o, minor: 12 };
    const view = homeRoutinesListView(rules, {
      ...old,
      folds: homeRoutineFolded(NO_ROUTINE_FOLDS, 'home', false),
    });
    expect(view.folds).toBe(false);
    expect(view.groups.every((g) => g.open)).toBe(true);
    expect(view.shared).toEqual([]);
    for (const locale of ['en', 'nl']) {
      const before = homeRoutineWords(locale, 12);
      const today = homeRoutineWords(locale, 13);
      const word = locale === 'en' ? /automation/i : /automatisering/i;
      const said = (w: typeof today, minor: number) => [
        w.newRule,
        w.tab.find,
        w.page.back,
        w.page.delete,
        w.room.title,
        w.room.all,
        homeRoomRulesCount(rules, { locale, minor }),
        homeRulesClosing('owner', null, 'Linden Lane', { locale, minor }),
      ];
      for (const text of said(before, 12)) expect(text).toMatch(word);
      for (const text of said(today, 13)) {
        expect(text).toMatch(/routine/i);
        expect(text).not.toMatch(word);
      }
    }
  });
});
