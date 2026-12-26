import { infrastructureGapsFor } from '@whombat/client';
import type { InfrastructureGap, InfrastructureRisk } from '@whombat/core';
import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { StatusMark } from '../../../components/StatusMark';
import things from '../Things.module.css';
import styles from './Infrastructure.module.css';
import { DetailsLink, MapLink, type Page, Portion } from './shared';

interface Readings {
  page: Page;
  gaps: InfrastructureGap[];
  selected?: string;
}

export function MissingReadings({ page, gaps, selected }: Readings) {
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

export function RelatedReadings(props: Readings | { page: Page; risk: InfrastructureRisk }) {
  const [open, setOpen] = useState(false);
  const { page } = props;
  const { T, view } = page;
  const risk = 'risk' in props ? props.risk : undefined;
  const scoped = useMemo(
    () => (open && risk ? infrastructureGapsFor(view, risk.nodeId) : []),
    [view, open, risk],
  );
  const { gaps, selected } = 'gaps' in props ? props : { gaps: scoped, selected: undefined };
  return (
    <details className={things.fold} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {risk ? (
          T.gapsCount(risk.gapCount)
        ) : (
          <>
            <StatusMark level="needsLook" /> {T.relatedGaps}
          </>
        )}
        <span className={things.foldMore}>
          {risk ? null : gaps.length} <Icon icon={ChevronRight} />
        </span>
      </summary>
      {open ? <MissingReadings page={page} gaps={gaps} selected={selected} /> : null}
    </details>
  );
}
