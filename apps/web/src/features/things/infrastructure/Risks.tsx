import { infrastructureRiskRows, infrastructureRiskSources } from '@whombat/client';
import type { InfrastructureRisk } from '@whombat/core';
import { useMemo, useState } from 'react';
import { EmptyNote } from '../../../components/ListState';
import { useWebI18n } from '../../../i18n/provider';
import { Card } from '../parts';
import { DependencyPaths, ShowWhy } from './DependencyPaths';
import styles from './Infrastructure.module.css';
import { RelatedReadings } from './MissingReadings';
import { MapLink, NodeIcon, type Page, SearchField } from './shared';

export function Risks(page: Page) {
  const { T, view } = page;
  const { tag } = useWebI18n();
  const [query, setQuery] = useState('');
  const { rows, matches } = useMemo(() => infrastructureRiskRows(view, query, tag), [view, query, tag]);
  if (!view.risks?.length) return <EmptyNote>{view.partial ? T.noRisksPartial : T.noRisks}</EmptyNote>;
  return (
    <>
      <p className={styles.words}>{T.risksHint}</p>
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
            {rows.map(({ node, risk, rank, examples }) => (
              <li key={node.id} value={rank}>
                <div className={styles.risk}>
                  <NodeIcon node={node} marks={page.marks} />
                  <div className={styles.text}>
                    <div className={styles.line}>
                      <MapLink page={page} node={node} />
                      <span className={styles.meta}>{T.kind[node.kind]}</span>
                    </div>
                    <p className={styles.words}>{T.riskSummary(risk)}</p>
                    {examples.length ? <p className={styles.meta}>{T.riskExamples(examples)}</p> : null}
                    {risk.gapCount ? <RelatedReadings page={page} risk={risk} /> : null}
                  </div>
                  <ShowWhy T={T} name={node.name}>
                    <RiskDetail page={page} risk={risk} matches={matches} />
                  </ShowWhy>
                </div>
              </li>
            ))}
          </ol>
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
