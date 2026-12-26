import { infrastructureRows } from '@whombat/client';
import type { InfrastructureGap } from '@whombat/core';
import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { StatusMark } from '../../../components/StatusMark';
import { useWebI18n } from '../../../i18n/provider';
import things from '../Things.module.css';
import styles from './Infrastructure.module.css';
import { DetailsLink, MapLink, type Page, Portion, SearchField } from './shared';

interface Readings {
  page: Page;
  gaps: InfrastructureGap[];
  selected?: string;
}

export function MissingReadings({ page, gaps, selected }: Readings) {
  const [open, setOpen] = useState(false);
  const { T } = page;
  return (
    <details className={things.fold} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <StatusMark level="needsLook" />
        {selected ? T.relatedGaps : T.gapsCount(gaps.length)}
        <span className={things.foldMore}>
          {selected ? gaps.length : null} <Icon icon={ChevronRight} />
        </span>
      </summary>
      {open ? (
        !selected && gaps.length > 1 ? (
          <ReadingSearch page={page} gaps={gaps} />
        ) : (
          <ReadingList page={page} gaps={gaps} selected={selected} />
        )
      ) : null}
    </details>
  );
}

function ReadingSearch({ page, gaps }: Readings) {
  const { tag } = useWebI18n();
  const { T, view, byId } = page;
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return gaps;
    const ids = new Set(infrastructureRows(view, query, tag).map(({ node }) => node.id));
    return gaps.filter(
      (gap) =>
        (gap.nodeId && ids.has(gap.nodeId)) ||
        T.gapReason(gap).toLowerCase().includes(needle) ||
        ((!gap.nodeId || !byId.has(gap.nodeId)) && T.gapUnknown.toLowerCase().includes(needle)),
    );
  }, [gaps, query, tag, view, T, byId]);
  return (
    <>
      <div className={styles.readingSearch}>
        <SearchField
          T={T}
          label={T.gaps}
          value={query}
          onChange={setQuery}
          clear={() => setQuery('')}
          enter={() => {
            const id = matches[0]?.nodeId;
            if (matches.length === 1 && id && byId.has(id)) page.choose(id);
          }}
        />
        {query.trim() && matches.length !== gaps.length ? (
          <span role="status" className={styles.meta}>
            {matches.length ? T.gapsCount(matches.length) : T.noResults}
          </span>
        ) : null}
      </div>
      <ReadingList page={page} gaps={matches} key={query} />
    </>
  );
}

function ReadingList({ page, gaps, selected }: Readings) {
  const { byId, T, view } = page;
  return (
    <Portion items={gaps} step={8} T={T}>
      {(shown) => (
        <ul className={styles.readings}>
          {shown.map((gap) => {
            const node = gap.nodeId && byId.get(gap.nodeId);
            return (
              <li key={JSON.stringify([gap.nodeId, gap.area, gap.reason])}>
                <div className={styles.line}>
                  {node && node.id !== selected ? (
                    <MapLink page={page} node={node} />
                  ) : (
                    <strong>{node ? node.name : T.gapUnknown}</strong>
                  )}
                  {gap.lastAt ? (
                    <time className={styles.meta} dateTime={gap.lastAt}>
                      {T.observed(gap.lastAt, view.timeZone)}
                    </time>
                  ) : null}
                </div>
                <p className={styles.words}>{T.gapReason(gap)}</p>
                <p className={styles.meta}>{T.gapAction(gap)}</p>
                {node && node.id !== selected ? <DetailsLink node={node} T={T} named /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </Portion>
  );
}
