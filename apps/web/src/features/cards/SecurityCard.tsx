/**
 * A known security problem in the chat (Whombat security-watch.md; the card kind `security`): how important it is, the
 * assistant's headline and what it means, the version there beside the one with the fix, the known problems as one bar,
 * and the buttons: Update where Whombat can, *How do I update it?* where it can't, and Ignore. It follows the update by
 * itself and turns green once the fix runs. Several findings are a row each under one Update.
 */
import {
  quietToasts,
  SECURITY_PATH,
  type SecurityBarPart,
  type SecurityCardRow,
  type SecurityCardView,
  type SecurityTrack,
  securityCardView,
  securityCardWords,
  securityText,
} from '@whombat/client';
import { useSecurityIgnore, useSecurityUpdate, useSendMessage } from '@whombat/client/react';
import { chatThreadHref, type SecurityCard as SecurityCardData } from '@whombat/core';
import { Check, ExternalLink, Flame, MapPin, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import { useMemo } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useNow } from '../messaging/useRoom';
import { AppLink } from '../things/parts';
import s from './SecurityCard.module.css';

/** A refusal's or failure's words stay up long enough to read. */
const FAILED_TOAST_MS = 6000;

type Words = ReturnType<typeof securityCardWords>;

/** What the card's buttons do; without them (a member's view) it only tells. */
export interface SecurityCardActions {
  update: (findingIds: readonly string[]) => void;
  how: () => void;
  ignore: (row: Pick<SecurityCardRow, 'id' | 'name'>, ignored: boolean) => void;
  busy: (findingId?: string) => boolean;
}

/** Four bars that rise, filled up to how important it is; the word beside them says it. */
function Gauge({ row }: { row: Pick<SecurityCardRow, 'level' | 'grade' | 'tone'> }) {
  return (
    <span className={s.gauge} data-tone={row.tone} data-level={row.level}>
      <span className={s.gaugeBars} aria-hidden="true">
        {[1, 2, 3, 4].map((n) => (
          <span key={n} data-on={n <= row.level || undefined} />
        ))}
      </span>
      {row.grade}
    </span>
  );
}

/** The version there and the one with the fix, as two ends of a line with a mark for each version between. */
function Track({ track, W, updating }: { track: SecurityTrack; W: Words; updating: boolean }) {
  return (
    <div
      className={s.track}
      role="img"
      aria-label={track.behind ? `${track.label} ${track.behind}.` : track.label}
      data-done={track.done || undefined}
      data-updating={updating || undefined}
    >
      <span className={s.end}>
        <span className={s.endLabel}>{track.done ? W.had : W.have}</span>
        <span className={s.version} title={track.fromExact}>
          {track.from}
        </span>
      </span>
      <span className={s.rail}>
        <span className={s.dot} data-end="from" />
        <span className={s.line}>
          {Array.from({ length: track.marks }, (_, i) => (
            // The marks are alike and never move.
            // biome-ignore lint/suspicious/noArrayIndexKey: marks have no ids
            <span key={i} className={s.tick} />
          ))}
          {track.behind ? <span className={s.behind}>{track.behind}</span> : null}
        </span>
        <span className={s.dot} data-end="to">
          <Icon icon={Check} size={11} strokeWidth={2.25} />
        </span>
      </span>
      <span className={s.end} data-end="to">
        <span className={s.endLabel}>{W.fixedIn}</span>
        <span className={s.version} title={track.toExact}>
          {track.to}
        </span>
      </span>
    </div>
  );
}

const Stack = ({ parts }: { parts: readonly SecurityBarPart[] }) => (
  <span className={s.stack} aria-hidden="true">
    {parts.map((p) => (
      <span key={p.severity} data-severity={p.severity} style={{ flexGrow: p.count }} title={p.words} />
    ))}
  </span>
);

/** The known problems by how bad they are: the total, one stacked bar, and what each part is. */
function Problems({ bar }: { bar: NonNullable<SecurityCardRow['bar']> }) {
  return (
    <div className={s.problems}>
      <p className={s.problemsHead}>
        <span className={s.total}>{bar.total}</span>
        {bar.exploited ? (
          <span className={s.exploited}>
            <Icon icon={Flame} size={13} />
            {bar.exploited}
          </span>
        ) : null}
      </p>
      <Stack parts={bar.parts} />
      <ul className={s.legend}>
        {bar.parts.map((p) => (
          <li key={p.severity}>
            <span className={s.swatch} data-severity={p.severity} aria-hidden="true" />
            {p.words}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Places({ name, places }: { name?: string; places: SecurityCardRow['places'] }) {
  if (!places.length && !name) return null;
  return (
    <ul className={s.places}>
      {name ? <li className={s.software}>{name}</li> : null}
      {places.map((p) => {
        const text = (
          <>
            <Icon icon={MapPin} size={12} />
            {p.name}
            {p.version ? <span className={s.placeVersion}>{p.version}</span> : null}
          </>
        );
        return (
          <li key={`${p.href ?? ''}${p.name}`}>
            {p.href ? (
              <AppLink href={p.href} className={s.chip}>
                {text}
              </AppLink>
            ) : (
              <span className={s.chip}>{text}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const Links = ({ links }: { links: SecurityCardRow['links'] }) =>
  links.map((l) => (
    <a key={l.id} href={l.url} target="_blank" rel="noreferrer" className={s.link}>
      {l.id}
      <Icon icon={ExternalLink} size={11} />
    </a>
  ));

/** One of several findings, on a row: what it is and where, its versions and its problems in small. */
function Row({ row, W, actions }: { row: SecurityCardRow; W: Words; actions: SecurityCardActions | null }) {
  return (
    <li className={s.row} data-finding={row.id} data-state={row.state}>
      <div className={s.rowHead}>
        <span className={s.rowName}>{row.name}</span>
        {row.state === 'open' ? (
          <Gauge row={row} />
        ) : (
          <span className={s.badge} data-tone={row.tone}>
            {row.state === 'fixed' ? <Icon icon={Check} size={12} strokeWidth={2.25} /> : null}
            {row.state === 'fixed' ? W.fixed : W.ignored}
          </span>
        )}
        {row.live ? <Live text={row.live} /> : null}
        {row.waiting ? <span className={s.badge}>{W.noFixYet}</span> : null}
      </div>
      {row.why && row.state === 'open' ? <p className={s.rowWhy}>{row.why}</p> : null}
      {row.track ? (
        <p className={s.rowTrack}>
          <span title={row.track.fromExact}>{row.track.from}</span>
          <span className={s.arrow} aria-hidden="true">
            →
          </span>
          <strong title={row.track.toExact}>{row.track.to}</strong>
          {row.track.behind ? <span className={s.rowBehind}>{row.track.behind}</span> : null}
        </p>
      ) : row.fix && row.state === 'open' ? (
        <p className={s.rowFix}>{row.fix}</p>
      ) : null}
      {row.bar ? (
        <div className={s.rowBar} role="img" aria-label={row.bar.label}>
          <Stack parts={row.bar.parts} />
          <span aria-hidden="true">{row.bar.total}</span>
        </div>
      ) : null}
      <div className={s.rowFoot}>
        <Places places={row.places} />
        <Links links={row.links.slice(0, 1)} />
        {actions && row.state !== 'fixed' ? (
          <button
            type="button"
            className={s.quiet}
            disabled={actions.busy(row.id)}
            aria-label={`${row.state === 'ignored' ? W.bringBack : W.ignore}: ${row.name}`}
            onClick={() => actions.ignore(row, row.state !== 'ignored')}
          >
            {row.state === 'ignored' ? W.bringBack : W.ignore}
          </button>
        ) : null}
      </div>
    </li>
  );
}

function Live({ text }: { text: string }) {
  return (
    <span className={s.live}>
      <span className={s.liveDot} aria-hidden="true" />
      {text}
    </span>
  );
}

/** The card as it shows, from its view; `actions` null: the viewer only reads it. */
export function SecurityCard({
  view,
  W,
  actions,
  id,
}: {
  view: SecurityCardView;
  W: Words;
  actions: SecurityCardActions | null;
  id?: string;
}) {
  const [first] = view.rows;
  const one = view.single ? first : null;
  const shield = view.phase === 'fixed' ? ShieldCheck : view.phase === 'ignored' ? ShieldOff : ShieldAlert;
  const { live } = view;
  return (
    <section
      id={id}
      className={s.card}
      data-card="security"
      data-phase={view.phase}
      data-tone={view.tone}
      aria-label={view.label}
    >
      <header className={s.head}>
        <span className={s.shield} data-live={live ? '' : undefined} aria-hidden="true">
          <Icon icon={shield} size={22} />
        </span>
        <div className={s.headText}>
          <p className={s.tags}>
            {view.badge ? (
              <span className={s.badge} data-tone={view.tone}>
                {view.badge}
              </span>
            ) : one ? (
              <Gauge row={one} />
            ) : null}
            {live ? <Live text={live} /> : null}
          </p>
          <h3 className={s.title}>{view.title}</h3>
        </div>
      </header>
      {view.text ? <p className={s.text}>{view.text}</p> : null}
      {one ? (
        <>
          <Places name={one.name} places={one.places} />
          {one.track ? <Track track={one.track} W={W} updating={view.phase === 'updating'} /> : null}
          {one.fix && view.phase !== 'fixed' ? <p className={s.fix}>{one.fix}</p> : null}
          {one.bar && view.phase !== 'ignored' ? <Problems bar={one.bar} /> : null}
        </>
      ) : (
        <ul className={s.rows}>
          {view.rows.map((r) => (
            <Row key={r.id} row={r} W={W} actions={actions} />
          ))}
        </ul>
      )}
      {view.status ? (
        <div className={s.status} data-tone={view.status.tone} role="status">
          {view.status.busy ? <span className={s.spin} aria-hidden="true" /> : null}
          <span>{view.status.text}</span>
        </div>
      ) : null}
      {view.steps ? (
        <div className={s.plan}>
          <p className={s.planHead}>{view.steps.head}</p>
          <ul>
            {view.steps.items.map((step, i) => (
              // Steps are the plan's own order; two may read alike.
              // biome-ignore lint/suspicious/noArrayIndexKey: a plan's steps have no ids
              <li key={i}>{step}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <footer className={s.foot}>
        {actions && (view.update || view.how) ? (
          <div className={s.buttons}>
            {view.update ? (
              <Button
                variant="primary"
                size="md"
                disabled={actions.busy()}
                onClick={() => actions.update(view.update?.findingIds ?? [])}
              >
                {view.update.label}
              </Button>
            ) : null}
            {view.how ? (
              <Button
                variant={view.update ? 'secondary' : 'primary'}
                size="md"
                disabled={actions.busy()}
                onClick={actions.how}
              >
                {view.how.label}
              </Button>
            ) : null}
            {one?.state === 'open' ? (
              <Button
                variant="ghost"
                size="md"
                disabled={actions.busy(one.id)}
                onClick={() => actions.ignore(one, true)}
              >
                {W.ignore}
              </Button>
            ) : null}
          </div>
        ) : actions && one?.state === 'ignored' ? (
          <div className={s.buttons}>
            <Button
              variant="secondary"
              size="md"
              disabled={actions.busy(one.id)}
              onClick={() => actions.ignore(one, false)}
            >
              {W.bringBack}
            </Button>
          </div>
        ) : null}
        <p className={s.links}>
          {one ? <Links links={one.links} /> : null}
          {actions ? (
            <AppLink href={SECURITY_PATH} className={s.link}>
              {W.page}
            </AppLink>
          ) : null}
        </p>
      </footer>
    </section>
  );
}

/** The card on a message, with what its buttons do. */
export function SecurityCardContainer({
  burrow,
  card,
  messageId,
  conversationId,
  inThread,
  anchorId,
  member = false,
}: {
  burrow: string;
  card: SecurityCardData;
  messageId: string;
  conversationId: string;
  /** Drawn in its own thread: a question about it shows right under it. */
  inThread: boolean;
  anchorId?: string;
  /** The viewer is a member: updating and ignoring are the owner's. */
  member?: boolean;
}) {
  const { tag } = useWebI18n();
  const W = useMemo(() => securityCardWords(tag), [tag]);
  const T = useMemo(() => securityText(tag), [tag]);
  const undo = useMemo(() => quietToasts(tag).undo, [tag]);
  const now = useNow(60_000);
  const view = useMemo(() => securityCardView(card, now, tag), [card, now, tag]);
  const toast = useToast();
  const navigateHref = useNavigateHref();
  const update = useSecurityUpdate(burrow, T, (message, o) =>
    toast.show(message, o.failed ? { duration: FAILED_TOAST_MS } : undefined),
  );
  const ignore = useSecurityIgnore(burrow, T, (message, o) => {
    if (o?.undo) toast.show(message, { action: { label: undo, onAction: o.undo } });
    else toast.show(message, o?.failed ? { duration: FAILED_TOAST_MS } : undefined);
  });
  const send = useSendMessage(
    { burrow, conversationId, threadRootId: messageId },
    { onError: () => toast.show(T.askFailed, { duration: FAILED_TOAST_MS }) },
  );
  const actions: SecurityCardActions = {
    update: update.update,
    how: () => {
      if (!view.how) return;
      send.mutate({ text: view.how.text });
      if (!inThread) navigateHref(chatThreadHref('chat', messageId));
    },
    ignore: (row, ignored) => ignore.set({ id: row.id, title: row.name }, ignored),
    busy: (id) => (id ? ignore.busy(id) : update.busy || send.isPending),
  };
  return <SecurityCard view={view} W={W} actions={member ? null : actions} id={anchorId} />;
}
