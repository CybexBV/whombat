/**
 * Fixture switch for Finance's guided start and setup rows (`localStorage['whombat:fixture-finance-start']`):
 * lets tests and visual checks open each step of the guided start, the end state with reading documents, and To do's
 * opening-balance setup row cleanly without changing the default `seeded` or `new` fixture worlds.
 *
 * i18n-ignore-file: fixture switch and made-up sample data.
 */
import type { FixtureBankLinks } from './financeFixtureBankLink';
import { HOLD, type World } from './financeFixtureWorld';

export const FINANCE_START_FIXTURE_KEY = 'whombat:fixture-finance-start';

export type FinanceStartFixtureMode = 'step1' | 'step2' | 'step3' | 'step4' | 'done' | 'setup_rows';

const MODES: readonly FinanceStartFixtureMode[] = ['step1', 'step2', 'step3', 'step4', 'done', 'setup_rows'];

export function financeStartFixtureMode(): FinanceStartFixtureMode | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(FINANCE_START_FIXTURE_KEY);
    return MODES.includes(raw as FinanceStartFixtureMode) ? (raw as FinanceStartFixtureMode) : null;
  } catch {
    return null;
  }
}

/** Shapes a seeded or new fixture world to show a specific guided-start step or setup state. */
export function applyFixtureStartMode(
  world: World,
  links: FixtureBankLinks,
  mode: FinanceStartFixtureMode | null = financeStartFixtureMode(),
): void {
  if (!mode) return;
  if (mode === 'step1') {
    world.enabled = true;
    world.admins = [];
    world.accounts = [];
    world.banks = [];
    world.mail = [];
    world.statements = [];
    world.lines = [];
    world.dossiers = [];
    world.entries = [];
    world.proposals = [];
    world.imports = [];
    links.links = [];
    return;
  }
  if (mode === 'setup_rows') {
    // Remove opening-balance entries for Holding so To do shows its opening_balance setup row with the email toggle.
    world.entries = world.entries.filter((e) => !(e.administrationId === HOLD && e.kind === 'opening'));
    return;
  }
  // Keep one business (Example Holding B.V.) starting 1 July 2026 so guided start steps are focused and crisp.
  world.enabled = true;
  world.admins = world.admins.filter((a) => a.id === HOLD);
  const admin = world.admins[0];
  if (admin) {
    admin.startDate = '2026-07-01';
  }
  world.accounts = world.accounts.filter((a) => a.administrationId === HOLD);
  world.banks = world.banks.filter((b) => b.administrationId === HOLD);
  world.statements = world.statements.filter((st) => st.administrationId === HOLD);
  world.lines = world.lines.filter((l) => l.administrationId === HOLD);
  world.dossiers = world.dossiers.filter((d) => d.administrationId === HOLD);
  world.entries = world.entries.filter((e) => e.administrationId === HOLD);
  world.proposals = world.proposals.filter((p) => p.administrationId === HOLD);
  world.imports = world.imports.filter((imp) => imp.administrationId === HOLD);
  links.links = [];

  if (mode === 'step2') {
    world.mail = [];
    world.statements = [];
    world.entries = world.entries.filter((e) => e.kind !== 'opening');
    return;
  }
  if (mode === 'step3') {
    world.statements = [];
    world.entries = world.entries.filter((e) => e.kind !== 'opening');
    return;
  }
  if (mode === 'step4') {
    world.entries = world.entries.filter((e) => e.kind !== 'opening');
    return;
  }
  if (mode === 'done') {
    // All 4 steps complete (business starting this quarter, mail, statement, opening balance present) + reading docs.
    const now = new Date();
    const qMonth = Math.floor(now.getUTCMonth() / 3) * 3 + 1;
    const quarterStart = `${now.getUTCFullYear()}-${String(qMonth).padStart(2, '0')}-01`;
    if (admin) admin.startDate = quarterStart;
    for (const e of world.entries) {
      if (e.kind === 'opening') e.entryDate = quarterStart;
    }
    for (const d of world.dossiers.slice(0, 3)) {
      d.status = 'new';
    }
  }
}
