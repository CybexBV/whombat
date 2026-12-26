import {
  type InfrastructureLink,
  infrastructureDetail,
  infrastructureGapsFor,
  infrastructureRows,
} from '@whombat/client';
import type { InfrastructureNode } from '@whombat/core';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MessageCircle,
  X,
} from 'lucide-react';
import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { Chip } from '../../../components/Chip';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { EmptyNote } from '../../../components/ListState';
import { useWebI18n } from '../../../i18n/provider';
import { Badge, Card } from '../parts';
import things from '../Things.module.css';
import styles from './Infrastructure.module.css';
import { MissingReadings } from './MissingReadings';
import { DetailsLink, NodeIcon, type Page, Portion, SearchField } from './shared';

type Detail = NonNullable<ReturnType<typeof infrastructureDetail>>;

export function DependencyMap({
  selected,
  focus,
  stale,
  onOverview,
  ...page
}: Page & { selected?: string; focus: RefObject<string | null>; stale: boolean; onOverview: () => void }) {
  const { tag } = useWebI18n();
  const { view, T, choose } = page;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const rows = useMemo(() => infrastructureRows(view, query, tag), [view, query, tag]);
  const active = rows.filter((row) => row.node.activities.length);
  const results = filter === 'active' ? active : rows;
  const browsing = !!query.trim() || !!filter;
  const detail = useMemo(() => (selected ? infrastructureDetail(view, selected) : null), [view, selected]);
  const gaps = useMemo(
    () => (view.gaps?.length ? infrastructureGapsFor(view, selected) : []),
    [view, selected],
  );
  const clear = () => {
    setQuery('');
    setFilter(null);
  };
  const pick = (next: string) => {
    clear();
    choose(next);
  };
  useLayoutEffect(() => {
    if (browsing || focus.current !== selected || !title.current) return;
    focus.current = null;
    title.current.focus();
  }, [selected, browsing, focus]);
  return (
    <>
      {!selected ? (
        <Card>
          <p className={styles.overview} role="status">
            {T.summary(view, stale)}
          </p>
          {gaps.length ? <MissingReadings page={page} gaps={gaps} /> : null}
        </Card>
      ) : null}
      {selected || view.nodes.length ? (
        <div className={styles.toolbar}>
          {selected ? (
            <Button variant="link" iconStart={<Icon icon={ChevronLeft} />} onClick={onOverview}>
              {T.overview}
            </Button>
          ) : null}
          {view.nodes.length ? (
            <>
              <SearchField
                T={T}
                input={input}
                value={query}
                onChange={setQuery}
                clear={clear}
                enter={() => {
                  if (browsing && results.length === 1 && results[0]) pick(results[0].node.id);
                }}
              />
              <Chip
                active={filter === 'all'}
                count={rows.length}
                onClick={() => setFilter(filter === 'all' ? null : 'all')}
              >
                {T.all}
              </Chip>
              <Chip
                active={filter === 'active'}
                count={active.length}
                onClick={() => setFilter(filter === 'active' ? null : 'active')}
              >
                {T.inUse}
              </Chip>
            </>
          ) : null}
        </div>
      ) : null}
      {browsing ? (
        <Card
          title={<span role="status">{results.length ? T.items(results.length) : T.noResults}</span>}
          link={
            <Button
              className={styles.clear}
              variant="link"
              iconEnd={<Icon icon={X} />}
              onClick={() => {
                clear();
                input.current?.focus();
              }}
            >
              {T.clearSearch}
            </Button>
          }
        >
          {results.length ? (
            <Portion key={JSON.stringify([query, filter])} items={results} step={24} T={T}>
              {(shown) => (
                <div className={styles.grid}>
                  {shown.map(({ node }) => (
                    <NodeButton key={node.id} page={page} node={node} pick={pick} />
                  ))}
                </div>
              )}
            </Portion>
          ) : null}
        </Card>
      ) : detail ? (
        <div className={styles.stack}>
          <div>
            <div className={cx(things.card, styles.focus)}>
              <div className={styles.identity}>
                <NodeIcon node={detail.node} marks={page.marks} size={26} />
                <div>
                  <div className={styles.line}>
                    <h2 className={styles.name} ref={title} tabIndex={-1}>
                      {detail.node.name}
                    </h2>
                    <Badge
                      tone={
                        detail.node.status === 'down' ? 'bad' : detail.node.status === 'up' ? 'ok' : 'mut'
                      }
                    >
                      {T.status[detail.node.status]}
                    </Badge>
                  </div>
                  <div className={styles.meta}>
                    {T.kind[detail.node.kind]}
                    {detail.node.observedAt ? (
                      <> · {T.observed(detail.node.observedAt, view.timeZone)}</>
                    ) : null}
                  </div>
                </div>
              </div>
              <div className={styles.actions}>
                <Button
                  size="sm"
                  iconStart={<Icon icon={MessageCircle} />}
                  onClick={() => page.ask(detail.node)}
                >
                  {T.ask}
                </Button>
                <DetailsLink node={detail.node} T={T} />
              </div>
              <div className={styles.summary}>
                <ActivityList
                  page={page}
                  detail={detail}
                  pick={pick}
                  uncertain={stale || gaps.length > 0 || (view.partial && !view.gaps?.length)}
                />
                <div className={styles.window}>
                  <h3>
                    <Icon icon={Clock3} size={17} /> {T.changeWindow}
                  </h3>
                  <strong>{T.window(view)}</strong>
                  <p className={styles.meta}>{T.windowHint}</p>
                </div>
              </div>
              {gaps.length ? (
                <div className={styles.related}>
                  <MissingReadings page={page} gaps={gaps} selected={selected} />
                </div>
              ) : null}
            </div>
            <div className={styles.branches}>
              <Branch page={page} links={detail.dependsOn} pick={pick} />
              <Branch page={page} links={detail.usedBy} pick={pick} usedBy={detail.node} />
            </div>
          </div>
          <Card id="infrastructure-affected" title={T.affected} meta={String(detail.affected.length)}>
            {detail.affected.length ? (
              <Portion items={detail.affected} step={6} T={T}>
                {(nodes) => (
                  <div className={styles.grid}>
                    {nodes.map((node) => (
                      <NodeButton key={node.id} page={page} node={node} pick={pick} />
                    ))}
                  </div>
                )}
              </Portion>
            ) : (
              <p className={cx(things.cardBody, styles.meta)}>{T.noAffected}</p>
            )}
          </Card>
        </div>
      ) : !view.nodes.length ? (
        <EmptyNote>{T.empty}</EmptyNote>
      ) : (
        <p className={styles.words}>
          {selected ? <>{T.missing} </> : null}
          {T.select}
        </p>
      )}
    </>
  );
}

type PickNode = (id: string) => void;

function Branch({
  page,
  links,
  pick,
  usedBy,
}: {
  page: Page;
  links: InfrastructureLink[];
  pick: PickNode;
  usedBy?: InfrastructureNode;
}) {
  const { T } = page;
  const title = usedBy ? T.usedBy : T.dependsOn;
  return (
    <section className={cx(styles.branch, links.length > 0 && styles.linked)} aria-label={title}>
      <h3>
        <Icon icon={usedBy ? ArrowUp : ArrowDown} />
        {title}
        <span className={things.meta}>{links.length}</span>
      </h3>
      {links.length ? (
        <Portion items={links} step={3} T={T}>
          {(shown) => (
            <ul className={styles.tree}>
              {shown.map(({ node, edge }) => (
                <li key={JSON.stringify([node.id, edge.kind, edge.evidence])}>
                  <NodeButton
                    page={page}
                    node={node}
                    pick={pick}
                    relationship={
                      <>
                        {T.relation[edge.kind]}
                        {usedBy ? <> {usedBy.name}</> : null} · {T.evidence[edge.evidence]}
                      </>
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </Portion>
      ) : (
        <p className={styles.meta}>{T.noLinks}</p>
      )}
    </section>
  );
}

function NodeButton({
  node,
  page,
  pick,
  relationship,
}: {
  node: InfrastructureNode;
  page: Page;
  pick: PickNode;
  relationship?: React.ReactNode;
}) {
  const { T } = page;
  return (
    <button className={styles.node} type="button" onClick={() => pick(node.id)}>
      <NodeIcon node={node} marks={page.marks} />
      <span className={styles.text}>
        <strong>{node.name}</strong>
        <span className={styles.meta}>
          {T.kind[node.kind]} · {T.status[node.status]}
        </span>
        {relationship ? <span className={styles.meta}>{relationship}</span> : null}
        {node.activities.length ? <span className={styles.use}>{T.activities(node)}</span> : null}
      </span>
      <Icon icon={ChevronRight} />
    </button>
  );
}

function ActivityList({
  page: { T, view },
  detail,
  pick,
  uncertain,
}: {
  page: Page;
  detail: Detail;
  pick: PickNode;
  uncertain: boolean;
}) {
  return (
    <div>
      <h3>
        <Icon icon={Activity} size={18} /> {T.inUse}
      </h3>
      {detail.active.length ? (
        <Portion items={detail.active} step={4} T={T}>
          {(nodes) =>
            nodes.map((node) => {
              const words = (
                <>
                  {node.name} ·{' '}
                  {node.activities.map((a, i) => (
                    <span key={a.kind}>
                      {i ? ' · ' : ''}
                      {T.activity(a)} ·{' '}
                      <time className={styles.meta} dateTime={a.at}>
                        {T.date(a.at, view.timeZone)}
                      </time>
                    </span>
                  ))}
                </>
              );
              return node.id === detail.node.id ? (
                <p className={styles.use} key={node.id}>
                  {words}
                </p>
              ) : (
                <button className={styles.use} key={node.id} type="button" onClick={() => pick(node.id)}>
                  {words}
                </button>
              );
            })
          }
        </Portion>
      ) : (
        <span className={styles.meta}>{uncertain ? T.status.unknown : T.noActivity}</span>
      )}
    </div>
  );
}
