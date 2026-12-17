/**
 * The maintenance review in words (Home API 2.35): owners and admins read it, only the owner confirms on the home
 * network or the box's own Link; every source and every job is counted once, a job Home makes unnecessary stays listed
 * and waits for the owner, one that stays with Home Assistant has nothing to confirm, and a confirmation names the
 * ledger's reference, never Home Assistant's. Juniper Court, the contract's invented home.
 */
import {
  MAINTENANCE_CONFIRM_REFUSALS,
  type MaintenanceOutput,
  type MaintenanceRow,
} from '@whombat/home-api/v2';
import { MEDIA_CALL_EXAMPLES, MEDIA_REFS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  type HomeMaintenanceAccess,
  homeMaintenanceAccessText,
  homeMaintenanceConfirmInput,
  homeMaintenanceErrorText,
  homeMaintenanceRefusalText,
  homeMaintenanceReviewAccess,
  homeMaintenanceReviewWords,
  homeMaintenanceRowView,
  homeMaintenanceTotalsView,
} from './maintenanceReview';

const W = homeMaintenanceReviewWords('en');
const V35 = { major: 2, minor: 35 } as const;
const NOW = Date.parse('2026-12-17T20:30:00+01:00');
const REVIEW = structuredClone(MEDIA_CALL_EXAMPLES['migration.maintenance'].output) as unknown as Extract<
  MaintenanceOutput,
  { status: 'review' }
>;
const [PURGE, BACKUP, SHELL] = REVIEW.rows as [MaintenanceRow, MaintenanceRow, MaintenanceRow];
const OWNER = homeMaintenanceReviewAccess(V35, { role: 'owner', route: 'home_network', connected: true });
const ADMIN = homeMaintenanceReviewAccess(V35, { role: 'admin', route: 'home_network', connected: true });

describe('who reads the review, and who confirms where', () => {
  it('nothing below 2.35, and nothing for a member or a role not known yet', () => {
    expect(
      homeMaintenanceReviewAccess(
        { major: 2, minor: 34 },
        { role: 'owner', route: 'home_network', connected: true },
      ),
    ).toEqual({ view: 'older' });
    for (const role of ['member', null] as const)
      expect(homeMaintenanceReviewAccess(V35, { role, route: 'home_network', connected: true })).toEqual({
        view: 'hidden',
      });
  });

  it('owners and admins read it on any route; only the owner confirms, and only at home or on the own Link', () => {
    const cases: [Parameters<typeof homeMaintenanceReviewAccess>[1], boolean, string | null][] = [
      [{ role: 'owner', route: 'home_network', connected: true }, true, null],
      [{ role: 'owner', route: 'own_link', connected: true }, true, null],
      [{ role: 'owner', route: 'whombat', connected: true }, false, 'route'],
      [{ role: 'owner', route: 'home_network', connected: false }, false, 'offline'],
      [{ role: 'admin', route: 'home_network', connected: true }, false, 'admin'],
    ];
    for (const [asker, confirm, why] of cases) {
      const access = homeMaintenanceReviewAccess(V35, asker);
      expect(access).toMatchObject({ view: 'shown', confirm, why });
      expect(homeMaintenanceAccessText(access)).toBe(why ? W.access[why as 'admin'] : null);
    }
  });
});

describe('the totals', () => {
  it('count every source and every job once, with the rules’ version', () => {
    const view = homeMaintenanceTotalsView(REVIEW);
    expect(view.headline).toContain('41');
    expect(view.sources.join(' ')).toContain('3');
    expect(view.sources.join(' ')).toContain('38');
    expect(view.outcomes.map((x) => x.count).reduce((a, b) => a + b, 0)).toBe(REVIEW.totals.maintenance);
    expect(view.skipped).toBeNull();
    expect(view.version).toContain(String(REVIEW.version));
  });

  it('keep sources too large to judge and steps a limit skipped in view', () => {
    const view = homeMaintenanceTotalsView({
      ...REVIEW,
      totals: { ...REVIEW.totals, sources: 43, unjudged: 2 },
      skipped: 5,
    });
    expect(view.sources).toHaveLength(3);
    expect(view.sources[2]).toContain('2');
    expect(view.skipped).toContain('5');
  });
});

describe('a job', () => {
  it('only says nothing is noticeable when no step has a noticeable effect', () => {
    const mixed = homeMaintenanceRowView({ ...PURGE, effects: ['none', 'backup_made'] }, OWNER, NOW);
    expect(mixed.effects).toContain(W.effects.backup_made);
    expect(mixed.effects).not.toContain(W.effects.none);
    expect(homeMaintenanceRowView({ ...PURGE, effects: ['none'] }, OWNER, NOW).effects).toContain(
      W.effects.none,
    );
  });

  it('keeps a job Home makes unnecessary listed, waiting for the owner, and says what they confirm', () => {
    const view = homeMaintenanceRowView(PURGE, OWNER, NOW);
    expect(view).toMatchObject({
      ref: MEDIA_REFS.purge,
      outcome: 'obsolete',
      outcomeText: W.outcome.obsolete,
      tone: 'warn',
      needsOwner: true,
      confirmed: false,
      state: W.waiting,
      ask: W.ask.obsolete,
      disabled: null,
    });
    expect(view.effects).toContain(W.effects.history_kept);
    expect(view.steps).toEqual([
      expect.objectContaining({
        path: 'actions[0]',
        service: 'recorder.purge',
        reason: W.reasons.own_history,
      }),
    ]);
    // An admin reads the same job as waiting for the owner.
    expect(homeMaintenanceRowView(PURGE, ADMIN, NOW).state).toBe(W.waitingOwner);
  });

  it('shows every step of a job Home does itself, with each step’s own reason', () => {
    const view = homeMaintenanceRowView(BACKUP, OWNER, NOW);
    expect(view.ask).toBe(W.ask.home_feature);
    expect(view.steps.map((s) => s.reason)).toEqual([W.reasons.own_backups, W.reasons.applied_on_save]);
    expect(view.steps.map((s) => s.outcome)).toEqual([W.stepOutcome.home_feature, W.stepOutcome.obsolete]);
  });

  it('asks nothing for a job that stays, and keeps a disabled job accounted for', () => {
    const view = homeMaintenanceRowView(SHELL, OWNER, NOW);
    expect(view).toMatchObject({
      outcome: 'stays',
      tone: 'plain',
      needsOwner: false,
      ask: null,
      state: W.nothingToConfirm,
      disabled: W.disabled,
      source: W.source.script,
    });
    expect(view.steps[0]?.service).toBe('shell_command.*');
  });

  it('says when it was confirmed, and how many steps aren’t shown', () => {
    const confirmed = homeMaintenanceRowView(
      { ...PURGE, confirmed: { at: '2026-12-17T20:15:00+01:00' }, moreSteps: 4 },
      OWNER,
      NOW,
    );
    expect(confirmed.tone).toBe('ok');
    expect(confirmed.state).toContain(W.confirmedAt.split(' {')[0] as string);
    expect(confirmed.more).toContain('4');
  });

  it('draws a mixed job by its maintenance, asking what that outcome needs', () => {
    const mixed = homeMaintenanceRowView({ ...BACKUP, outcome: 'mixed' }, OWNER, NOW);
    expect(mixed.outcomeText).toBe(W.outcome.mixed);
    expect(mixed.ask).toBe(W.ask.home_feature);
  });
});

describe('the owner’s confirmation', () => {
  it('names the revision seen and the ledger’s reference, never Home Assistant’s id', () => {
    expect(homeMaintenanceConfirmInput(4, MEDIA_REFS.purge, true)).toEqual(
      MEDIA_CALL_EXAMPLES['migration.maintenance.confirm'].input,
    );
    expect(() => homeMaintenanceConfirmInput(4, 'automation.nightly_purge', true)).toThrow();
    expect(() => homeMaintenanceConfirmInput(0, MEDIA_REFS.purge, true)).toThrow();
  });

  it('says every refusal, and that an older Home box doesn’t review jobs yet', () => {
    for (const why of MAINTENANCE_CONFIRM_REFUSALS) {
      expect(homeMaintenanceRefusalText(why)).not.toBe('');
      expect(homeMaintenanceRefusalText(why, { locale: 'nl' })).not.toBe(homeMaintenanceRefusalText(why));
    }
    expect(
      homeMaintenanceErrorText(new HomeBoxV2Error({ code: 'unknown_call', call: 'migration.maintenance' })),
    ).toBe(W.access.older);
  });

  it('never offers confirming to anyone the contract refuses', () => {
    const offered = (a: HomeMaintenanceAccess) => a.view === 'shown' && a.confirm;
    expect(offered(ADMIN)).toBe(false);
    expect(
      offered(homeMaintenanceReviewAccess(V35, { role: 'owner', route: 'whombat', connected: true })),
    ).toBe(false);
    expect(offered(OWNER)).toBe(true);
  });
});
