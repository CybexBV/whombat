import { infrastructureRiskRows, infrastructureRiskSources } from '@whombat/client';
import type { InfrastructureRisk } from '@whombat/core';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { EmptyNote } from '../../../components/ListState';
import { useWebI18n } from '../../../i18n/provider';
import { Card } from '../parts';
import { DependencyPaths, ShowWhy } from './DependencyPaths';
import styles from './Infrastructure.module.css';
import { MapLink, NodeIcon, type Page, SearchField } from './shared';

export function Risks(page: Page) {
  const { T, view } = page;
  const { tag } = useWebI18n();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const { rows, matches, firstExtraIndex, note } = useMemo(
    () => infrastructureRiskRows(view, query, tag, expanded),
    [view, query, tag, expanded],
  );
  const firstExtra = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (expanded) firstExtra.current?.focus();
  }, [expanded]);
  if (!view.risks?.length) return <EmptyNote>{note ? T.noRisksPartial : T.noRisks}</EmptyNote>;
  return (
    <>
      <div className={styles.clue}>
        <h2 className={styles.name}>{T.risks}</h2>
        <p className={styles.words}>{T.risksHint}</p>
        {note ? <p className={styles.meta}>{note}</p> : null}
      </div>
      <div className={styles.toolbar}>
        <SearchField
          T={T}
          value={query}
          onChange={setQuery}
          clear={() => setQuery('')}
          enter={() => {
            if (rows.length === 1 && rows[0]) page.choose(rows[0].node.id);
          }}
        />
        {matches ? (
          <span role="status" className={styles.meta}>
            {rows.length ? T.items(rows.length) : T.noResults}
          </span>
        ) : null}
      </div>
      {rows.length ? (
        <Card>
          <ol className={styles.risks} aria-label={T.risks}>
            {rows.map(({ node, risk, rank }, index) => (
              <li key={node.id} value={rank}>
                <div className={styles.risk}>
                  <NodeIcon node={node} marks={page.marks} />
                  <div className={styles.text}>
                    <div className={styles.line}>
                      <MapLink
                        page={page}
                        node={node}
                        ref={index === firstExtraIndex ? firstExtra : undefined}
                      />
                      <span className={styles.meta}>{T.kind[node.kind]}</span>
                    </div>
                    <p className={styles.words}>{T.riskUses(risk)}</p>
                  </div>
                  <ShowWhy T={T} name={node.name}>
                    <p className={styles.meta}>{T.riskSummary(risk)}</p>
                    <RiskDetail page={page} risk={risk} matches={matches} />
                  </ShowWhy>
                </div>
              </li>
            ))}
          </ol>
          {firstExtraIndex !== undefined ? (
            <Button
              className={styles.more}
              variant="link"
              aria-expanded={expanded}
              iconEnd={<Icon icon={expanded ? ChevronUp : ChevronDown} />}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? T.showLess : T.showAll}
            </Button>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}

function RiskDetail({
  page,
  risk,
  matches,
}: {
  page: Page;
  risk: InfrastructureRisk;
  matches: ReadonlySet<string> | null;
}) {
  const { view } = page;
  const sources = useMemo(() => infrastructureRiskSources(view, risk, matches), [view, risk, matches]);
  return <DependencyPaths page={page} sources={sources} target={risk.nodeId} />;
}
