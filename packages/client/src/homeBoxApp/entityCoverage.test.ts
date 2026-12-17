/**
 * Entity coverage in words (Home API 2.27): who sees it and who opens entries, the score worked out from the fixed
 * list's counts with an exact percentage that never rounds up to the target and none for a list not read whole, what
 * Home can't support kept apart by kind, a row that never shows more than it proves, and the owner's choice of changes
 * for the next fixed list as the contract takes it.
 */
import {
  type EntityBaselineAccept,
  type EntityQueueBucket,
  type EntityRow,
  MigrationEntitiesInput,
  type MigrationEntitiesOutput,
} from '@whombat/home-api/v2';
import {
  ENTITY_BUCKETS,
  ENTITY_EXAMPLES,
  ENTITY_REFS,
  ENTITY_ROWS,
  ENTITY_SUMMARY,
  ENTITY_SUMMARY_FRESH,
  ENTITY_SUMMARY_UNFROZEN,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  formatEntityPercent,
  homeEntitiesAccess,
  homeEntitiesBucketView,
  homeEntitiesEntriesInput,
  homeEntitiesEntryLine,
  homeEntitiesFreshUntil,
  homeEntitiesMayRead,
  homeEntitiesOffered,
  homeEntitiesQueueInput,
  homeEntitiesReadOnlyText,
  homeEntitiesSpoken,
  homeEntitiesSummaryView,
  homeEntitiesUnsupportedView,
  homeEntitiesWords,
  homeEntityAcceptChoice,
  homeEntityChoiceKey,
  homeEntityCounts,
  homeEntityDetailView,
  homeEntityPickable,
  homeEntityPreviewInput,
  homeEntityPreviewView,
  homeEntityRefusalText,
  homeEntityRowView,
  homeEntityStage,
} from './entityCoverage';

const V27 = { major: 2, minor: 27 } as const;
/** The contract's examples, written `as const`, as the plain shapes the views take. */
const plain = <T>(x: unknown) => structuredClone(x) as T;
const CHECKED = Date.parse(ENTITY_SUMMARY.checked);
const summary = { status: 'summary', summary: ENTITY_SUMMARY } as const;
const owner = { role: 'owner', route: 'home_network', connected: true } as const;
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(CHECKED) };
const nl = { ...o, locale: 'nl' };
type Summary = Extract<MigrationEntitiesOutput, { status: 'summary' }>['summary'];
type Detail = Extract<MigrationEntitiesOutput, { status: 'entry' }>;
type Preview = Extract<MigrationEntitiesOutput, { status: 'preview' }>;
const SUMMARY = plain<Summary>(ENTITY_SUMMARY);
const bucket = (b: unknown) => plain<EntityQueueBucket>(b);

describe('the percentage', () => {
  it('writes hundredths exactly and never rounds up to the target', () => {
    expect(formatEntityPercent(1200, 'en')).toBe('12.00 %');
    expect(formatEntityPercent(9499, 'en')).toBe('94.99 %');
    expect(formatEntityPercent(9499, 'nl')).toBe('94,99 %');
    expect(formatEntityPercent(9500, 'nl')).toBe('95,00 %');
    expect(formatEntityPercent(5, 'en')).toBe('0.05 %');
    expect(formatEntityPercent(10_000, 'en')).toBe('100.00 %');
    // Nothing outside 0 to 100 % reaches the page.
    expect(formatEntityPercent(-3, 'en')).toBe('0.00 %');
    expect(formatEntityPercent(12_000, 'en')).toBe('100.00 %');
  });

  it('works the score out from the counts, 95 % rounded up, whatever the answer claimed', () => {
    const s = homeEntitiesSummaryView(SUMMARY, o).score;
    expect(s).toMatchObject({ independent: 24, total: 200, met: false, share: 12 });
    expect(s?.percent).toContain('12.00 %');
    expect(s?.needed).toContain('190');
    expect(s?.remaining).toContain('166');
    expect(s?.neededShare).toBe(95);
    // 94,999 of 100,000 is short of the target: 94.99 %, and one more needed.
    const near = {
      ...ENTITY_SUMMARY,
      score: { ...ENTITY_SUMMARY.score, total: 100_000, independent: 94_999 },
    } as unknown as Summary;
    const nv = homeEntitiesSummaryView(near, o).score;
    expect(nv?.percent).toContain('94.99 %');
    expect(nv?.met).toBe(false);
    expect(nv?.remaining).toMatch(/\b1\b/);
    const at = { ...near, score: { ...near.score, independent: 95_000 } } as Summary;
    expect(homeEntitiesSummaryView(at, o).score).toMatchObject({ met: true, remaining: null });
  });

  it('gives a fixed list not read whole no percentage and never calls it met', () => {
    const partial = {
      ...ENTITY_SUMMARY,
      score: { ...ENTITY_SUMMARY.score, complete: false, independent: 200 },
    } as unknown as Summary;
    const s = homeEntitiesSummaryView(partial, o).score;
    expect(s).toMatchObject({ percent: null, share: null, neededShare: null, met: false });
    expect(s?.percentLine).toBe(homeEntitiesWords('en').score.noPercent);
    expect(homeEntitiesEntryLine(partial, o)).not.toContain('%');
  });

  it('has no score before there is a fixed list, and says why', () => {
    const fresh = homeEntitiesSummaryView(plain<Summary>(ENTITY_SUMMARY_FRESH), o);
    expect(fresh.score).toBeNull();
    expect(fresh.none).toBe(homeEntitiesWords('en').score.nothing);
    expect(fresh.observer).not.toBeNull();
    const unfrozen = homeEntitiesSummaryView(plain<Summary>(ENTITY_SUMMARY_UNFROZEN), o);
    expect(unfrozen.score).toBeNull();
    expect(unfrozen.none).toBe(homeEntitiesWords('en').score.none);
    expect(unfrozen.inventory).toContain(homeEntitiesWords('en').inventory.partial);
    expect(unfrozen.total).toBe(150);
    expect(unfrozen.hasBaseline).toBe(false);
    expect(unfrozen.waiting).toBe(0);
    expect(homeEntitiesEntryLine(plain<Summary>(ENTITY_SUMMARY_UNFROZEN), o)).toContain('150');
  });
});

describe('who sees the coverage and who opens entries', () => {
  it('speaks it from 2.27 on Home API 2 only, to owners and admins', () => {
    expect(homeEntitiesSpoken({ major: 2, minor: 26 })).toBe(false);
    expect(homeEntitiesSpoken(V27)).toBe(true);
    expect(homeEntitiesSpoken({ major: 3, minor: 27 })).toBe(false);
    expect(homeEntitiesSpoken(null)).toBe(false);
    expect(homeEntitiesMayRead('owner')).toBe(true);
    expect(homeEntitiesMayRead('admin')).toBe(true);
    expect(homeEntitiesMayRead('member')).toBe(false);
    expect(homeEntitiesOffered(V27, 'member')).toBe(false);
    expect(homeEntitiesOffered({ major: 2, minor: 26 }, 'owner')).toBe(false);
  });

  it('keeps an older box on the move’s pages, whatever the answer says', () => {
    expect(homeEntitiesAccess({ major: 2, minor: 26 }, summary, CHECKED, owner)).toEqual({ view: 'older' });
    expect(homeEntitiesAccess(null, summary, CHECKED, owner)).toEqual({ view: 'older' });
  });

  it('opens entries only to the owner on the household’s own routes, and choices only while current', () => {
    const at = CHECKED + 10_000;
    expect(homeEntitiesAccess(V27, summary, at, owner)).toMatchObject({
      view: 'coverage',
      entries: true,
      accept: true,
      readOnly: null,
      percentBp: 1200,
    });
    expect(homeEntitiesAccess(V27, summary, at, { ...owner, route: 'own_link' })).toMatchObject({
      entries: true,
    });
    expect(homeEntitiesAccess(V27, summary, at, { ...owner, route: 'whombat' })).toMatchObject({
      view: 'coverage',
      entries: false,
      accept: false,
      readOnly: 'relay',
    });
    expect(homeEntitiesAccess(V27, summary, at, { ...owner, role: 'admin' })).toMatchObject({
      view: 'coverage',
      entries: false,
      readOnly: 'admin',
    });
    const offline = homeEntitiesAccess(V27, summary, at, { ...owner, connected: false });
    expect(offline).toMatchObject({ view: 'coverage', entries: false, current: false, readOnly: 'offline' });
    // No route while the session isn't open counts as a Whombat's, never as the home network.
    expect(homeEntitiesAccess(V27, summary, at, { ...owner, route: null })).toMatchObject({
      entries: false,
      readOnly: 'relay',
    });
  });

  it('stops offering choices two minutes after the box worked it out, and says when', () => {
    expect(homeEntitiesFreshUntil(ENTITY_SUMMARY)).toBe(CHECKED + 120_000);
    expect(homeEntitiesAccess(V27, summary, CHECKED + 120_000, owner)).toMatchObject({ accept: true });
    const stale = homeEntitiesAccess(V27, summary, CHECKED + 121_000, owner);
    expect(stale).toMatchObject({ view: 'coverage', current: false, accept: false, readOnly: 'stale' });
    if (stale.view !== 'coverage') throw new Error('coverage');
    expect(homeEntitiesReadOnlyText(stale, o)).toContain('09:30');
  });

  it('shows nothing to a member, for an answer that doesn’t read, or one from the future', () => {
    expect(homeEntitiesAccess(V27, summary, CHECKED, { ...owner, role: 'member' })).toEqual({
      view: 'unavailable',
      why: 'member',
    });
    expect(homeEntitiesAccess(V27, summary, CHECKED, { ...owner, role: null })).toMatchObject({
      why: 'member',
    });
    expect(homeEntitiesAccess(V27, { status: 'summary' }, CHECKED, owner)).toMatchObject({ why: 'answer' });
    expect(homeEntitiesAccess(V27, ENTITY_EXAMPLES.entries.output, CHECKED, owner)).toMatchObject({
      why: 'answer',
    });
    expect(homeEntitiesAccess(V27, summary, CHECKED - 60_000, owner)).toMatchObject({ why: 'future' });
  });

  it('takes no percentage on trust: a claimed one that the counts don’t make doesn’t read', () => {
    const claimed = {
      status: 'summary',
      summary: { ...ENTITY_SUMMARY, score: { ...ENTITY_SUMMARY.score, percentBp: 9500, met: true } },
    };
    expect(homeEntitiesAccess(V27, claimed, CHECKED, owner)).toMatchObject({ view: 'unavailable' });
  });

  it('reads the summary a saved change answered with', () => {
    const saved = ENTITY_EXAMPLES.confirm.output;
    const seen = homeEntitiesAccess(V27, saved, Date.parse(saved.summary.checked), owner);
    expect(seen).toMatchObject({ view: 'coverage', accept: true });
    if (seen.view === 'coverage') expect(seen.summary.revision).toBe(42);
  });
});

describe('the summary', () => {
  it('keeps the fixed list before beside the score, and every stage counted', () => {
    const v = homeEntitiesSummaryView(SUMMARY, o);
    expect(v.revision).toBe(41);
    expect(v.earlier?.line).toContain('5.05 %');
    expect(v.stages.map((s) => s.stage)).toEqual([
      'identified',
      'bound',
      'locally_ready',
      'verified',
      'independent',
    ]);
    expect(v.stages.reduce((n, s) => n + s.count, 0)).toBe(200);
    expect(v.hasBaseline).toBe(true);
    expect(v.queue).toBe(176);
    expect(v.observer).toBeNull();
    // A compatibility control, a stale reading and an empty widget are named as what holds entries back.
    expect(v.quality.join(' ')).toMatch(/2\b/);
    expect(v.quality.length).toBeGreaterThanOrEqual(9);
    expect(v.tracks.map((t) => t.track)).toContain('app_sensor');
  });

  it('keeps hardware, accounts, kinds of value and Home Assistant-only parts apart', () => {
    const u = homeEntitiesUnsupportedView(SUMMARY.unsupported, o);
    expect(u.any).toBe(30);
    const kinds = u.kinds.map((k) => k.kind);
    expect(kinds).toEqual(['hardware', 'account', 'field_type', 'ha_only']);
    const fields = u.kinds.find((k) => k.kind === 'field_type');
    expect(fields?.count).toBe(12);
    expect(fields?.items.length).toBeGreaterThan(0);
    // Hardware lists only integrations for hardware; never an account's.
    const hardware = u.kinds.find((k) => k.kind === 'hardware');
    const account = u.kinds.find((k) => k.kind === 'account');
    expect(hardware?.items.map((i) => i.key).every((k) => k.startsWith('hardware:'))).toBe(true);
    expect(account?.items.map((i) => i.key).every((k) => k.startsWith('account:'))).toBe(true);
    expect(homeEntitiesUnsupportedView(plain<Summary>(ENTITY_SUMMARY_FRESH).unsupported, o)).toMatchObject({
      any: 0,
      kinds: [],
    });
  });

  it('says the line on the move’s pages in Dutch with the Dutch decimal mark', () => {
    expect(homeEntitiesEntryLine(SUMMARY, nl)).toContain('12,00 %');
    expect(homeEntitiesEntryLine(SUMMARY, o)).toContain('12.00 %');
  });

  it('puts the queue’s essential and safety work first by tier, and names what each bucket holds back', () => {
    const e = homeEntitiesBucketView(bucket(ENTITY_BUCKETS.essential), o);
    expect(e).toMatchObject({ essential: true, safety: false, tier: 'essential_dependency' });
    expect(homeEntitiesBucketView(bucket(ENTITY_BUCKETS.safety), o)).toMatchObject({ safety: true });
    expect(e.reach.length).toBeGreaterThan(0);
    expect(new Set([e.key, homeEntitiesBucketView(bucket(ENTITY_BUCKETS.safety), o).key]).size).toBe(2);
  });
});

describe('one entry', () => {
  it('counts the hall temperature: proven, local and on Home alone', () => {
    const row = plain<EntityRow>(ENTITY_ROWS.independent);
    expect(homeEntityStage(row)).toBe('independent');
    expect(homeEntityCounts(row)).toBe(true);
    expect(homeEntityRowView(row, o)).toMatchObject({
      counts: true,
      tone: 'ok',
      changedSince: false,
      isNew: false,
    });
  });

  it('never shows a lamp Home Assistant still switches as on Home alone, whatever reached the app', () => {
    const lamp = plain<EntityRow>(ENTITY_ROWS.compatibility);
    expect(homeEntityCounts(lamp)).toBe(false);
    expect(homeEntityRowView(lamp, o)).toMatchObject({ counts: false, tone: 'warn' });
    // The same lamp claimed as independent drops to what it proves.
    const claimed = { ...lamp, stage: 'independent', gap: 'none', blockers: [] } as EntityRow;
    expect(homeEntityStage(claimed)).not.toBe('independent');
    expect(homeEntityCounts(claimed)).toBe(false);
  });

  it('never credits a stale reading or a changed entry', () => {
    const stale = plain<EntityRow>(ENTITY_ROWS.stale);
    expect(homeEntityCounts(stale)).toBe(false);
    expect(homeEntityRowView(stale, o).proof).toContain(homeEntitiesWords('en').row.proofOld.split('{')[0]);
    const changed = plain<EntityRow>(ENTITY_ROWS.changed);
    expect(homeEntityRowView(changed, o)).toMatchObject({ changedSince: true, counts: false });
    const asIndependent = { ...changed, stage: 'independent', gap: 'none', blockers: [] } as EntityRow;
    expect(homeEntityStage(asIndependent)).not.toBe('independent');
  });

  it('lists each check an entry needs, with how many passed and were proven', () => {
    const v = homeEntityRowView(plain<EntityRow>(ENTITY_ROWS.compatibility), o);
    expect(v.needs.map((n) => n.cls)).toEqual(['read', 'event', 'write', 'freshness']);
    expect(v.needs.every((n) => !n.done)).toBe(true);
    const detail = homeEntityDetailView(plain<Detail>(ENTITY_EXAMPLES.entry.output), o);
    expect(detail.requirements).toHaveLength(2);
    expect(detail.requirements[0]).toMatchObject({ cls: 'event', localOk: true, proven: false });
    expect(detail.requirements[0]?.limits).toContain('2');
    expect(detail.requirements[1]?.limits).toContain('1');
    expect(detail.requirementsMore).toBeNull();
  });
});

describe('reads the owner asks', () => {
  it('sends only filters chosen, checked against the contract', () => {
    // The contract fills in its page size; nothing else rides along.
    expect(homeEntitiesEntriesInput({})).toEqual({ action: 'entries', limit: 40 });
    expect(homeEntitiesEntriesInput({ changed: true, track: 'app_sensor' }, 'p2')).toEqual({
      action: 'entries',
      changed: true,
      track: 'app_sensor',
      after: 'p2',
      limit: 40,
    });
    expect(homeEntitiesQueueInput({ tier: 'safety_dependency' })).toMatchObject({
      action: 'queue',
      tier: 'safety_dependency',
    });
    expect(() => MigrationEntitiesInput.parse(homeEntitiesEntriesInput({ essential: true }))).not.toThrow();
  });
});

describe('the owner’s next fixed list', () => {
  const rows = ENTITY_EXAMPLES.entries.output.rows.map((r) => plain<EntityRow>(r));

  it('takes only entries changed or new since the fixed list, at the version seen', () => {
    expect(homeEntityPickable(ENTITY_ROWS.changed, true)).toBe(true);
    expect(homeEntityPickable(ENTITY_ROWS.independent, true)).toBe(false);
    expect(homeEntityPickable(ENTITY_ROWS.changed, false)).toBe(false);
    const picked = new Set([ENTITY_REFS.porchMotion, ENTITY_REFS.hallTemperature]);
    const choice = homeEntityAcceptChoice(rows, picked, true);
    expect(choice).toEqual({
      accept: { kind: 'changes', entries: [{ entry: ENTITY_REFS.porchMotion, version: 3 }] },
      picked: 1,
      tooMany: false,
    });
    expect(homeEntityPreviewInput(41, choice.accept ?? { kind: 'freeze' })).toEqual(
      ENTITY_EXAMPLES.preview.input,
    );
    expect(homeEntityAcceptChoice(rows, new Set(), true).accept).toBeNull();
  });

  it('takes none when more than 32 are picked, so nothing is cut off unseen', () => {
    const many = Array.from({ length: 33 }, (_, i) => ({
      entry: `ec_changedentry${String(i).padStart(4, '0')}`,
      version: 2,
      baseline: 1,
    }));
    const choice = homeEntityAcceptChoice(many, new Set(many.map((r) => r.entry)), true);
    expect(choice).toEqual({ accept: null, picked: 33, tooMany: true });
    const fits = homeEntityAcceptChoice(many.slice(0, 32), new Set(many.map((r) => r.entry)), true);
    expect(fits.accept).not.toBeNull();
  });

  it('keys the same choice the same whatever order it was picked in', () => {
    const a: EntityBaselineAccept = {
      kind: 'changes',
      entries: [
        { entry: 'ec_b', version: 1 },
        { entry: 'ec_a', version: 2 },
      ],
    };
    const b: EntityBaselineAccept = {
      kind: 'changes',
      entries: [
        { entry: 'ec_a', version: 2 },
        { entry: 'ec_b', version: 1 },
      ],
    };
    expect(homeEntityChoiceKey(41, a)).toBe(homeEntityChoiceKey(41, b));
    expect(homeEntityChoiceKey(42, a)).not.toBe(homeEntityChoiceKey(41, a));
  });

  it('says what the preview changes, keeps the score before and when it stops holding', () => {
    const p = homeEntityPreviewView(plain<Preview>(ENTITY_EXAMPLES.preview.output), o);
    expect(p.title).toMatch(/2\b.*\b3/);
    expect(p.whole).toBe(true);
    expect(p.keeps).toContain('12.00 %');
    expect(p.lines).toContain('All 200 entries need new proof');
    expect(p.holds).toContain('09:35');
    const first = homeEntityPreviewView(plain<Preview>(ENTITY_EXAMPLES.previewFirst.output), o);
    expect(first).toMatchObject({ whole: false, keeps: null });
    expect(first.wholeLine).toBe(homeEntitiesWords('en').baseline.partial);
    expect(first.lines.join(' ')).toContain('150');
    expect(first.lines.join(' ')).not.toContain('new proof');
  });

  it('says every refusal in both languages', () => {
    for (const why of [
      'stale',
      'expired',
      'unknown_confirm',
      'request_reused',
      'route',
      'unknown_ref',
      'version_changed',
      'not_changed',
      'no_inventory',
      'empty',
      'no_baseline',
    ] as const) {
      expect(homeEntityRefusalText(why, o)).not.toBe('');
      expect(homeEntityRefusalText(why, nl)).not.toBe(homeEntityRefusalText(why, o));
    }
  });
});
