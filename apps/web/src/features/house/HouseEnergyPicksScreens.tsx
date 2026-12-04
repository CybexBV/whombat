/**
 * House settings → Energy meters (web): lets the owner pick which kWh meters count for grid in/out, solar,
 * battery charged/used, and individual devices, or reset back to suggestions.
 */
import { formatHouseError, houseRefusal } from '@whombat/client/house';
import {
  energyRolePickCount,
  formatEnergyCandidateSubtitle,
  formatEnergyCandidateTitle,
  formatEnergyPicksRow,
  HOUSE_ENERGY_CANDIDATE_FILTERS,
  HOUSE_ENERGY_ROLES,
  houseEnergyPicksWords,
  sameHouseEnergyPicks,
  toggleEnergyPickInRole,
} from '@whombat/client/house-history';
import {
  useHouseEnergyCandidates,
  useHouseEnergyPicks,
  useHouseEnergyPicksSet,
} from '@whombat/client/house-history/react';
import {
  energyPickRoleOf,
  type HouseEnergyCandidatesFilter,
  type HouseEnergyPicks,
  type HouseEnergyRole,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import historyStyles from './HouseHistory.module.css';
import { useUnsavedChanges } from './settingsGuard';

function refusalWords(err: unknown, locale: string | undefined): string {
  const code = houseRefusal(err)?.code;
  if (code === 'invalid_target') return houseEnergyPicksWords(locale).invalidTarget;
  return formatHouseError(code, locale);
}

/** The Energy meters row in House settings. Hidden from the reference compare (`data-house-settings-list`). */
export function EnergyPicksSettingsRow({ burrow, onOpen }: { burrow: string; onOpen: () => void }) {
  const { tag: locale } = useWebI18n();
  const w = houseEnergyPicksWords(locale);
  const page = useHouseEnergyPicks(burrow).data;
  return (
    <div data-house-settings-list="energy">
      <h3>{w.section}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.title}</b>
          <small>{page ? formatEnergyPicksRow(page.picks, page.source, locale) : w.row.none}</small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            aria-label={`${w.row.change}: ${w.title}`}
            onClick={onOpen}
          >
            {w.row.change}
          </button>
        </div>
      </div>
    </div>
  );
}

export function HouseEnergyPicksSubView({
  burrow,
  onToast,
}: {
  burrow: string;
  onToast: (message: string) => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseEnergyPicksWords(locale);
  const pageQuery = useHouseEnergyPicks(burrow);
  const page = pageQuery.data;
  const set = useHouseEnergyPicksSet(burrow);

  const [draft, setDraft] = useState<HouseEnergyPicks | null>(null);
  const [role, setRole] = useState<HouseEnergyRole>('grid_in');
  const [filter, setFilter] = useState<HouseEnergyCandidatesFilter>('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const picks = draft ?? page?.picks ?? null;
  const changed = Boolean(page && draft !== null && !sameHouseEnergyPicks(draft, page.picks));
  useUnsavedChanges(changed);

  const candidates = useHouseEnergyCandidates(
    burrow,
    filter === 'picked' && !changed ? 'picked' : 'all',
    query,
    { enabled: Boolean(page) },
  );

  if (pageQuery.isLoading) return <p className={styles.hint}>{t('common.loading')}</p>;
  if (!page || !picks) {
    return (
      <p className={styles.errorNote} role="alert">
        {pageQuery.error ? refusalWords(pageQuery.error, locale) : formatHouseError(null, locale)}
      </p>
    );
  }

  const canReset = changed || page.source === 'owner' || !sameHouseEnergyPicks(picks, page.suggested);

  const visibleCandidates =
    filter === 'picked'
      ? candidates.candidates.filter((c) => energyPickRoleOf(picks, c.capabilityId) === role)
      : candidates.candidates;

  const save = async () => {
    setError(null);
    try {
      await set.mutateAsync({ picks });
      setDraft(null);
      onToast(w.saved);
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  const reset = async () => {
    setError(null);
    if (page.source !== 'owner' && sameHouseEnergyPicks(page.picks, page.suggested)) {
      setDraft(null);
      onToast(page.hasHaSuggestions ? w.resetDoneHa : w.resetDone);
      return;
    }
    try {
      const next = await set.mutateAsync({ reset: true });
      setDraft(null);
      onToast(next.hasHaSuggestions ? w.resetDoneHa : w.resetDone);
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  return (
    <>
      {error ? (
        <p className={styles.errorNote} role="alert">
          {error}
        </p>
      ) : null}

      <h3>{w.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.source[page.source].title}</b>
          <small>{w.source[page.source].hint}</small>
        </div>
      </div>

      <fieldset className={historyStyles.roleTabs} aria-label={w.rolesLabel}>
        {HOUSE_ENERGY_ROLES.map((r) => {
          const count = energyRolePickCount(picks, r);
          return (
            <button
              key={r}
              type="button"
              className={historyStyles.roleTab}
              aria-pressed={role === r}
              onClick={() => setRole(r)}
            >
              <span>{w.roles[r].label}</span>
              {count > 0 ? <span className={historyStyles.roleCount}>{count}</span> : null}
            </button>
          );
        })}
      </fieldset>

      <h3>{w.roles[role].label}</h3>
      <p className={styles.hint}>{w.roles[role].hint}</p>

      <div className={styles.fieldRow}>
        <fieldset className={styles.pick} aria-label={w.roles[role].label} style={{ border: 0, margin: 0 }}>
          {HOUSE_ENERGY_CANDIDATE_FILTERS.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {w.filter[f]}
            </button>
          ))}
        </fieldset>
      </div>

      <input
        type="search"
        className={styles.input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={w.search}
        aria-label={w.search}
      />

      {visibleCandidates.length === 0 && !candidates.isFetching ? (
        <p className={styles.hint}>
          {query.trim()
            ? interpolate(w.noMatch, { query: query.trim() })
            : filter === 'picked'
              ? w.nonePicked
              : w.empty}
        </p>
      ) : null}

      {visibleCandidates.map((c) => {
        const currentRole = energyPickRoleOf(picks, c.capabilityId);
        const on = currentRole === role;
        const title = formatEnergyCandidateTitle(c);
        const subtitle = formatEnergyCandidateSubtitle(c, currentRole, role, locale);
        return (
          <div key={c.capabilityId} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{title}</b>
              {subtitle ? <small>{subtitle}</small> : null}
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={interpolate(w.toggleLabel, { name: title, role: w.roles[role].label })}
                className={styles.sw}
                disabled={set.isPending}
                onClick={() => setDraft(toggleEnergyPickInRole(picks, c.capabilityId, role))}
              />
            </div>
          </div>
        );
      })}

      {candidates.hasMore ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={candidates.isFetching}
            onClick={candidates.more}
          >
            {w.more}
          </button>
        </div>
      ) : null}

      <div className={historyStyles.picksActions}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          disabled={!canReset || set.isPending}
          onClick={() => void reset()}
        >
          {w.reset}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={!changed || set.isPending}
          onClick={() => void save()}
        >
          {w.save}
        </button>
      </div>
    </>
  );
}
