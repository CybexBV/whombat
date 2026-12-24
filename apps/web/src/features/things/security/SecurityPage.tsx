/**
 * Security (`/security`, Whombat security-watch.md): the known security problems in what the person runs, one row each
 * in the box's own words (what it means for them, what fixes it, where it runs, the public advisories), grouped by what
 * they ask: Update now, For later, and folded closed what doesn't affect them and what they ignored. Then where Whombat
 * looked and what it can't compare, so the list never looks complete when it isn't. In the Servers place: the list
 * beside it on a wide window.
 */
import {
  placeWords,
  quietToasts,
  SECURITY_PLACE_LEVEL,
  type SecurityGroupView,
  securityAskSubject,
  securityGroups,
  securityText,
  severityTone,
  startedChatPath,
} from '@whombat/client';
import {
  useSecurityIgnore,
  useSecurityProblems,
  useSecurityUpdate,
  useStartChat,
  useTheAgent,
} from '@whombat/client/react';
import { chatThreadHref, type SecurityFinding, type SecurityPlace } from '@whombat/core';
import { ChevronDown, ExternalLink, ShieldAlert } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { useNavigateHref } from '../../../app/routing/navigation';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { EmptyNote, ErrorNote, SkeletonRows } from '../../../components/ListState';
import { StatusMark } from '../../../components/StatusMark';
import { useToast } from '../../../components/Toast';
import { useWebI18n } from '../../../i18n/provider';
import { useAgentWords } from '../../../i18n/words';
import { useBurrowContext, useNow } from '../../messaging/useRoom';
import { Crumb } from '../dashboard/PageHead';
import { AppLink, Card } from '../parts';
import things from '../Things.module.css';
import styles from './Security.module.css';

/** A refusal's or failure's words stay up long enough to read. */
const FAILED_TOAST_MS = 6000;

const TAG = { bad: styles.tagBad, warn: styles.tagWarn, mut: styles.tagMut } as const;

type Words = ReturnType<typeof securityText>;

export function SecurityPage({ burrow }: { burrow: string }) {
  const { tag } = useWebI18n();
  const T = useMemo(() => securityText(tag), [tag]);
  const toast = useToast();
  const { agent } = useTheAgent(burrow);
  const agentWords = useAgentWords(agent?.name);
  const { timeZone } = useBurrowContext(burrow);
  const now = useNow(30_000);
  const { supported, data, isPending, isError, refetch } = useSecurityProblems(burrow);
  const undo = useMemo(() => quietToasts(tag).undo, [tag]);
  const ignore = useSecurityIgnore(burrow, T, (message, o) => {
    if (!message) return;
    if (o?.undo) toast.show(message, { action: { label: undo, onAction: o.undo } });
    else toast.show(message, o?.failed ? { duration: FAILED_TOAST_MS } : undefined);
  });
  const update = useSecurityUpdate(burrow, T, (message, o) =>
    toast.show(message, o.failed ? { duration: FAILED_TOAST_MS } : undefined),
  );
  const start = useStartChat(burrow);
  const navigateHref = useNavigateHref();
  const ask = (f: SecurityFinding) => {
    start
      .mutateAsync({ text: f.ask, subject: securityAskSubject(f) })
      .then((result) => {
        if (result.status === 'ok') navigateHref(startedChatPath(result.data));
        else toast.show(T.askFailed, { duration: FAILED_TOAST_MS });
      })
      .catch(() => toast.show(T.askFailed, { duration: FAILED_TOAST_MS }));
  };

  return (
    <div className={things.scroll}>
      <div className={things.page} data-page="security">
        <Crumb href="/servers" label={placeWords(tag).servers.back} />
        <header className={styles.head}>
          <span className={styles.icon} aria-hidden="true">
            <Icon icon={ShieldAlert} size={26} />
          </span>
          <div className={styles.headText}>
            <h1 className={styles.title}>{T.title}</h1>
            {data?.readAt ? (
              <>
                <p className={styles.summary}>{data.summary}</p>
                <p className={styles.checked}>{T.checked(data.readAt, now, timeZone)}</p>
              </>
            ) : null}
          </div>
        </header>
        {!supported ? (
          <EmptyNote>{T.older}</EmptyNote>
        ) : isError && !data ? (
          <ErrorNote message={T.failed} retryLabel={T.retry} onRetry={() => void refetch()} />
        ) : isPending || !data ? (
          <section className={things.card} aria-busy="true" aria-label={T.loading}>
            <div className={styles.loading}>
              <SkeletonRows count={4} />
            </div>
          </section>
        ) : (
          <>
            {data.problem ? (
              <p className={styles.problem} role="status">
                <StatusMark level="needsLook" />
                <span>{data.problem}</span>
              </p>
            ) : null}
            {data.readAt === null && !data.problem ? (
              <section className={cx(things.card, styles.first)}>
                <p>{T.first}</p>
              </section>
            ) : null}
            {securityGroups(data).map((g) => (
              <Group key={g.group} view={g} title={T.groups[g.group]}>
                {g.findings.map((f) => (
                  <Finding
                    key={f.id}
                    finding={f}
                    T={T}
                    agentName={agentWords.Name}
                    askLabel={agentWords.ask}
                    busy={ignore.busy(f.id)}
                    updating={update.busy}
                    onUpdate={() => update.update([f.id])}
                    onIgnore={(value) => ignore.set(f, value)}
                    onAsk={() => ask(f)}
                  />
                ))}
              </Group>
            ))}
            {data.places.length ? (
              <Card title={T.places} id="security-places">
                <ul className={styles.list}>
                  {data.places.map((p) => (
                    <Place key={p.thing ?? p.name} place={p} />
                  ))}
                </ul>
                <p className={things.cardNote}>{data.note}</p>
              </Card>
            ) : (
              <p className={styles.note}>{data.note}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** A group's card: open, or folded closed under its title and count (what asks nothing of the person). */
function Group({ view, title, children }: { view: SecurityGroupView; title: string; children: ReactNode }) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const id = `security-${view.group}`;
  const count = String(view.findings.length);
  if (!view.folded)
    return (
      <Card title={title} meta={count} id={id}>
        <ul className={styles.list}>{children}</ul>
      </Card>
    );
  return (
    <section className={things.card} id={id} aria-labelledby={`${id}-title`}>
      <h2 className={styles.foldHead}>
        <button
          type="button"
          className={styles.fold}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen((was) => !was)}
        >
          <span id={`${id}-title`}>{title}</span>
          <span className={things.meta}>{count}</span>
          <Icon icon={ChevronDown} size={17} className={styles.chevron} />
        </button>
      </h2>
      {open ? (
        <ul id={listId} className={styles.list}>
          {children}
        </ul>
      ) : null}
    </section>
  );
}

function Finding({
  finding: f,
  T,
  agentName,
  askLabel,
  busy,
  updating,
  onUpdate,
  onIgnore,
  onAsk,
}: {
  finding: SecurityFinding;
  T: Words;
  agentName: string;
  askLabel: string;
  busy: boolean;
  updating: boolean;
  onUpdate: () => void;
  onIgnore: (ignored: boolean) => void;
  onAsk: () => void;
}) {
  return (
    <li className={styles.row} data-finding={f.id}>
      <div className={styles.main}>
        <p className={styles.what}>
          <span className={styles.name}>{f.title}</span>
          <span className={cx(styles.tag, TAG[severityTone(f.severity)])}>{f.severityWords}</span>
          {f.exploited ? <span className={cx(styles.tag, styles.tagBad)}>{T.exploited}</span> : null}
        </p>
        <p className={styles.words}>{f.words}</p>
        {f.fix ? <p className={styles.fix}>{f.fix}</p> : null}
        {f.checking ? (
          <p className={styles.checking}>
            <StatusMark level="learning" />
            <span>{T.checking(agentName)}</span>
          </p>
        ) : null}
        {f.update === 'doing' ? (
          <p className={styles.checking}>
            <StatusMark level="learning" />
            <span>{T.updating(agentName)}</span>
          </p>
        ) : null}
        <dl className={styles.facts}>
          {f.targets.length ? (
            <div>
              <dt>{T.where}</dt>
              {f.targets.map((t) => (
                <dd key={`${t.thing}:${t.name}`}>
                  {t.href ? (
                    <AppLink href={t.href} className={styles.factLink}>
                      {t.name}
                    </AppLink>
                  ) : (
                    t.name
                  )}
                  {t.installed ? ` ${t.installed}` : null}
                </dd>
              ))}
            </div>
          ) : null}
          {f.advisories.length ? (
            <div>
              <dt>{T.about}</dt>
              {f.advisories.map((a) => (
                <dd key={a.id}>
                  <a href={a.url} target="_blank" rel="noreferrer" className={styles.factLink}>
                    {a.id}
                    <Icon icon={ExternalLink} size={12} />
                  </a>
                </dd>
              ))}
              {f.more > 0 ? <dd>{T.more(f.more)}</dd> : null}
            </div>
          ) : null}
        </dl>
      </div>
      <div className={styles.actions}>
        {f.update === 'ready' && f.group !== 'ignored' ? (
          <Button size="sm" variant="primary" disabled={updating} onClick={onUpdate}>
            {T.update}
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" onClick={onAsk}>
          {askLabel}
        </Button>
        {f.group === 'ignored' ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onIgnore(false)}>
            {T.bringBack}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onIgnore(true)}>
            {T.ignore}
          </Button>
        )}
        {f.thread ? (
          <AppLink href={chatThreadHref('chat', f.thread.threadRootId)} className={styles.link}>
            {T.openThread}
          </AppLink>
        ) : null}
      </div>
    </li>
  );
}

function Place({ place: p }: { place: SecurityPlace }) {
  return (
    <li className={styles.place} data-place-state={p.state}>
      <span className={styles.placeMark}>
        <StatusMark level={SECURITY_PLACE_LEVEL[p.state]} />
      </span>
      <div className={styles.main}>
        <p className={styles.placeName}>
          {p.href ? (
            <AppLink href={p.href} className={styles.placeLink}>
              {p.name}
            </AppLink>
          ) : (
            p.name
          )}
        </p>
        <p className={styles.placeWords}>{p.words}</p>
      </div>
    </li>
  );
}
