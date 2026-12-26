import { chatThreadHref, type RecurringProblem } from '@whombat/core';
import { ChevronRight, History, MessageCircle, Network, Repeat2 } from 'lucide-react';
import { useMemo } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { EmptyNote } from '../../../components/ListState';
import { AppLink, Badge, Card } from '../parts';
import things from '../Things.module.css';
import styles from './Infrastructure.module.css';
import { DetailsLink, NodeIcon, type Page, Portion } from './shared';

export function RecurringProblems(page: Page & { now: number }) {
  const {
    view: { nodes, problems, timeZone },
    T,
  } = page;
  const byId = useMemo(() => new Map(nodes.map((n) => [n.thingId ?? n.id, n])), [nodes]);
  if (!problems.length) return <EmptyNote>{T.noProblems}</EmptyNote>;
  return (
    <Portion items={problems} step={8} T={T}>
      {(shown) =>
        shown.map((problem) => {
          const { name, active, words, thingId, followUp, threadRootId } = problem;
          const node = byId.get(thingId);
          return (
            <Card
              key={JSON.stringify([thingId, problem.check, problem.subject, problem.nature])}
              title={
                <span className={styles.identity}>
                  {node ? <NodeIcon node={node} marks={page.marks} /> : <Icon icon={History} />}
                  {name}
                </span>
              }
              meta={<Badge tone={active ? 'warn' : 'mut'}>{active ? T.active : T.resolved}</Badge>}
            >
              <div className={things.cardBody}>
                <p className={styles.words}>{words}</p>
                <p className={styles.meta}>{T.pattern(problem, timeZone)}</p>
                {followUp ? (
                  <div className={styles.follow}>
                    <Icon icon={Repeat2} />
                    <div>
                      <strong>{T.followUp}</strong>
                      <p className={styles.words}>{T.follow(followUp, timeZone)}</p>
                      {followUp.checkedAt ? (
                        <time
                          className={styles.meta}
                          title={T.date(followUp.checkedAt, timeZone)}
                          dateTime={followUp.checkedAt}
                        >
                          {T.checked(followUp.checkedAt, page.now, timeZone)}
                        </time>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
              <Evidence problem={problem} T={T} timeZone={timeZone} />
              <div className={cx(styles.footer, styles.actions)}>
                {threadRootId ? (
                  <AppLink href={chatThreadHref('chat', threadRootId)} className={styles.link}>
                    <Icon icon={MessageCircle} /> {T.openThread}
                  </AppLink>
                ) : (
                  <Button
                    size="sm"
                    iconStart={<Icon icon={MessageCircle} />}
                    onClick={() => page.ask(problem)}
                  >
                    {T.investigate}
                  </Button>
                )}
                {node ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconStart={<Icon icon={Network} />}
                      onClick={() => page.choose(node.id)}
                    >
                      {T.map}
                    </Button>
                    <DetailsLink node={node} T={T} />
                  </>
                ) : null}
              </div>
            </Card>
          );
        })
      }
    </Portion>
  );
}

function Evidence({
  problem: { changes, fixes, occurrences },
  T,
  timeZone,
}: {
  problem: RecurringProblem;
  T: Page['T'];
  timeZone: string;
}) {
  return (
    <>
      {changes.length || fixes.length ? (
        <div className={styles.facts}>
          {changes.length ? (
            <section>
              <h3>{T.changes}</h3>
              {changes.map((c) => (
                <div key={JSON.stringify([c.words, c.lastAt])}>
                  <p className={styles.words}>{c.words}</p>
                  <p className={styles.meta}>
                    {T.times(c.count)} · {T.date(c.lastAt, timeZone)}
                  </p>
                </div>
              ))}
              <p className={styles.meta}>{T.correlation}</p>
            </section>
          ) : null}
          {fixes.length ? (
            <section>
              <h3>{T.fixes}</h3>
              {fixes.map((f) => (
                <div key={JSON.stringify([f.words, f.at])}>
                  <p className={styles.words}>{f.words}</p>
                  <time dateTime={f.at} className={styles.meta}>
                    {T.date(f.at, timeZone)}
                  </time>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      ) : null}
      {occurrences.length ? (
        <details className={things.fold}>
          <summary>
            <Icon icon={History} />
            {T.occurrences}
            <span className={things.foldMore}>
              <Icon icon={ChevronRight} />
            </span>
          </summary>
          <div className={cx(things.cardBody, styles.line)}>
            {occurrences.map((at) => (
              <time key={at} dateTime={at} className={styles.meta}>
                {T.date(at, timeZone)}
              </time>
            ))}
          </div>
        </details>
      ) : null}
    </>
  );
}
