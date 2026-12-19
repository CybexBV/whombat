/**
 * The person's homes in the sidebar, under their own label after the places (one Whombat) or after Your Whombats (All
 * Whombats): each Home box once however many Whombats reach it, drawn as a Whombat's row with the house on wood
 * (docs/decisions/home.md HOM-81). A row opens the home's own pages; a join that waits doesn't open. Nothing shows for
 * a person without a home.
 */
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import { boxMenu, type MenuPlace, shortCount } from '@whombat/client/unified';
import { useEffect, useId, useMemo } from 'react';
import sidebarStyles from '../../app/shell/AssistantSidebar.module.css';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import {
  HomeRowMark,
  useHomeBoxEntries,
  useHomeHub,
  useHomeSeen,
  useOpenHomeBox,
} from '../homeBoxApp/homeHubContext';
import type { HomeBoxHub } from '../homeBoxApp/hub';

const ALL: MenuPlace = { kind: 'all' };

export function HomeBoxesSection() {
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  if (!hub || entries.length === 0) return null;
  return <HomeBoxRows hub={hub} entries={entries} />;
}

function HomeBoxRows({ hub, entries }: { hub: HomeBoxHub; entries: readonly HomeBoxEntry[] }) {
  const open = useOpenHomeBox();
  const { tag } = useWebI18n();
  const labelId = `${useId().replace(/:/g, '')}-homes`;
  const seen = useHomeSeen(hub);
  const menu = useMemo(
    () => boxMenu({ whombats: [], homes: entries, place: ALL, app: 'web', seen, locale: tag }),
    [entries, seen, tag],
  );
  const rows = menu.homes;
  // Where the homes are listed the browser opens its session with each, so its row says how it is now.
  useEffect(() => {
    hub.look?.();
  }, [hub]);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={labelId} data-all-homeboxes="">
      <div className={sidebarStyles.label}>
        <h2 id={labelId} className={sidebarStyles.labelText}>
          {menu.lists.homes}
        </h2>
      </div>
      {rows.map((r) => {
        const hooks = { 'data-homebox': r.box, 'data-reach': r.reach, 'data-dot': r.dot ?? 'none' };
        const body = (
          <>
            <HomeRowMark row={r} small />
            <span className={sidebarStyles.navLabel}>{r.name}</span>
            {r.waiting ? (
              <span
                className={cx(sidebarStyles.count, sidebarStyles.badge, sidebarStyles.badgeNews)}
                aria-hidden="true"
              >
                {shortCount(r.waiting)}
              </span>
            ) : null}
          </>
        );
        return r.opens ? (
          <button
            key={r.box}
            type="button"
            className={sidebarStyles.navRow}
            aria-label={r.label}
            onClick={() => open(r.box)}
            {...hooks}
          >
            {body}
          </button>
        ) : (
          <div key={r.box} className={sidebarStyles.navRow} role="note" aria-label={r.label} {...hooks}>
            {body}
          </div>
        );
      })}
    </section>
  );
}
