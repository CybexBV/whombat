import { useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { dailyFigureAt } from '@whombat/avatars/daily';
import {
  askText,
  NeedsNewerAppError,
  type NeedsYouApprovalCard,
  type NeedsYouButton,
  type NeedsYouGlyph,
  type NeedsYouListGroupView,
  type NeedsYouListRow,
  needsYouApprovalCard,
  needsYouButtonGoes,
  needsYouIntent,
  needsYouListIntent,
  needsYouListView,
  needsYouMore,
  needsYouSettledText,
  problemText,
  startedChatPath,
  type ThingCard,
  teamReportDraftOfHref,
  teamReportDraftPath,
  teamReportWords,
  threadToOpen,
} from '@whombat/client';
import { commitOutcomeText, hostErrorInfo } from '@whombat/client/hosts';
import { queryKeys } from '@whombat/client/query';
import {
  useAheadFeedback,
  useAnswerFromInbox,
  useBootstrap,
  useBringBackWatch,
  useDiscussNeedsYou,
  useHandleLook,
  useHomeOverview,
  useIgnoreNeedsYou,
  useMyRole,
  usePromoteAhead,
  useSessionProtocol,
  useSetBurrowPurpose,
  useStartChat,
  useStopWatchingNeedsYou,
  useTheAgent,
  useUpdateLooksAhead,
} from '@whombat/client/react';
import { replyOnPlaceholder } from '@whombat/client/unified';
import { type AheadNamedSource, thingId } from '@whombat/core';
import { isBackupPasskeyHref, protocolAtLeast, UNIFIED_APP_MINOR } from '@whombat/protocol/session';
import {
  ArrowUp,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  type LucideIcon,
  Mail,
  MessageCircleQuestion,
  Plug,
  Power,
  ReceiptEuro,
  Server,
  Star,
  TriangleAlert,
} from 'lucide-react';
import { Fragment, type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { useNavigateHref, useSearchUpdate } from '../../app/routing/navigation';
import { LoadErrorNote } from '../../app/runtime';
import { cx } from '../../components/cx';
import { DustyCard } from '../../components/DustyCard';
import { DustyFigure } from '../../components/DustyFigure';
import { Icon } from '../../components/Icon';
import { SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { LOOKS_AHEAD_WORDS } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { useNeedsYouWords } from '../../i18n/words';
import { useBackupPasskeyTap } from '../../managed/backupPasskey';
import { NameClashNotice } from '../agent/NameClashNotice';
import { AskCard } from '../approvals/AskCard';
import { useAskToCheck, useUnknownAnswer } from '../approvals/unknownAnswer';
import { AppLink } from '../files/AppLink';
import home from '../home/Home.module.css';
import { LookSays } from '../home/LookSays';
import { useNeedsYouActions } from '../home/useHomeActions';
import { useBurrowContext, useNow } from '../messaging/useRoom';
import { MenuButton } from '../things/manage/MenuButton';
import { useThingLinkProps } from '../things/prefetch';
import { useThingCard } from '../things/useKnownThings';
import { HomeIssues } from '../unified/allHomesIssues';
import { HomesNow, useHomesNowBoxes } from '../unified/homesNow';
import { PurposePromptBanner } from '../unified/PurposePicker';
import type { RowWhombat } from '../unified/rowWhombat';
import styles from './NeedsYouScreen.module.css';

/** A row drawn by whoever lists it (All Whombats), with whether a link names it. */
type RenderRow = (row: NeedsYouListRow, focused: boolean) => ReactNode;

export interface NeedsYouScreenProps {
  burrow: string;
}

const GLYPHS: Record<NeedsYouGlyph, LucideIcon> = {
  alert: TriangleAlert,
  power: Power,
  skill: Star,
  question: MessageCircleQuestion,
  connection: Plug,
  server: Server,
  calendar: Calendar,
  mail: Mail,
  finance: ReceiptEuro,
};

/**
 * The Inbox (`/inbox`; Whombat inbox.md IBX-01…, needs-you-list.md NYL-01…NYL-09): the one list of what needs the
 * person, in the shared groups (`needsYouListView`) — **Needs you** (the only one that counts: the sidebar's badge),
 * **{assistant}’s on it** (its face says it is looking), **Heads-ups** folded under one row, **Later** with Bring it back
 * and **Settled** pinned to the bottom of the screen (inbox.md IBX-09). A row is Connections' slim line: its
 * glyph, the title in bold with its detail after a “·”, where and when under it, what the assistant says by its face,
 * and its buttons — its way forward and ✓ Settle, then its ⋯ More (Ask {assistant} to handle it, Talk to {assistant}
 * about it, Remind me tomorrow, Stop watching this). `?item=` (a push, a link) scrolls to that item and marks it. Live
 * through `home.changed`.
 */
export function NeedsYouScreen({ burrow }: NeedsYouScreenProps) {
  const { tag: uiLocale } = useWebI18n();
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const { timeZone } = useBurrowContext(burrow);
  const now = useNow(60_000);
  const { data, error, refetch, isRefetchError } = useHomeOverview({ params: { burrow } });
  const { managed } = useAppServices();
  const myRole = useMyRole(burrow);
  const protocol = useSessionProtocol();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const setPurposeMut = useSetBurrowPurpose(burrow);
  const promptKey = `whombat:purpose-prompt:${managed?.applianceId ?? 'local'}:${bootstrap?.burrow.id ?? burrow}`;
  const [purposeDismissed, setPurposeDismissed] = useState(false);
  useEffect(() => {
    try {
      setPurposeDismissed(window.localStorage.getItem(promptKey) === 'dismissed');
    } catch {
      setPurposeDismissed(false);
    }
  }, [promptKey]);
  const showPurposePrompt =
    Boolean(managed) &&
    protocolAtLeast(protocol, UNIFIED_APP_MINOR) &&
    !purposeDismissed &&
    bootstrap?.burrow != null &&
    bootstrap.burrow.purpose == null &&
    myRole.known &&
    myRole.role === 'owner';
  const navigateHref = useNavigateHref();
  const { words } = useTheAgent(burrow);
  const thingCard = useThingCard(burrow);
  // An item that needs the person about one server or connection shows that thing's Dusty card.
  const rowCard = (row: NeedsYouListRow) =>
    row.item.subject ? thingCard(thingId(row.item.subject.kind, row.item.subject.id)) : null;
  const view = useMemo(
    () => (data ? needsYouListView(data, { now, timeZone, assistant: words.name, locale: uiLocale }) : null),
    [data, now, timeZone, words.name, uiLocale],
  );
  const focus = useRouterState({
    select: (s) => {
      const item = (s.location.search as Record<string, unknown>).item;
      return typeof item === 'string' ? item : null;
    },
  });
  const act = useListActions(burrow, timeZone, words);
  // Homes Your homes reads over the browser's own sessions: the passkey's At home card leaves them out.
  const homesNow = useHomesNowBoxes();
  const youEmpty = view ? !view.groups.some((g) => g.key === 'you') : false;
  // Settled is pinned to the bottom of the screen (inbox.md IBX-09); the rest scrolls above it.
  const settled = view?.groups.find((g) => g.key === 'settled') ?? null;
  const listed = view?.groups.filter((g) => g.key !== 'settled') ?? [];

  return (
    <div className={styles.screen} data-screen="inbox">
      <div className={home.scroll}>
        <div className={cx(home.main, styles.page)}>
          <div className={styles.titleText}>
            <h1>{NEEDS_YOU_WORDS.title}</h1>
            <p>{NEEDS_YOU_WORDS.subtitle(words)}</p>
          </div>
          {/* Another of the owner's Whombats has an agent of this name: they may want to tell them apart. */}
          {myRole.known && myRole.role === 'owner' ? <NameClashNotice burrow={burrow} /> : null}
          {showPurposePrompt && bootstrap?.burrow && (
            <PurposePromptBanner
              name={bootstrap.burrow.name}
              onSave={async ({ purpose, accent, applyDefaults }) => {
                await setPurposeMut.mutateAsync({
                  params: { burrow },
                  body: { purpose, accent, applyDefaults },
                });
                managed?.onPurposeChanged?.({ purpose, accent });
              }}
              onDismiss={() => {
                setPurposeDismissed(true);
                try {
                  window.localStorage.setItem(promptKey, 'dismissed');
                } catch {
                  // ignore
                }
              }}
            />
          )}
          {error && !data ? (
            error instanceof NeedsNewerAppError ? (
              <LoadErrorNote error={error} message={NEEDS_YOU_WORDS.readFailed} />
            ) : (
              <ReadProblem
                title={NEEDS_YOU_WORDS.readFailed}
                body={NEEDS_YOU_WORDS.noSaved}
                error={error}
                name={words.name}
                onRetry={() => void refetch()}
                onAsk={act.askAboutRead}
              />
            )
          ) : !view ? (
            <section
              className={cx(home.card, styles.readState)}
              role="status"
              aria-label={NEEDS_YOU_WORDS.loading}
            >
              <p className={styles.readBody}>{NEEDS_YOU_WORDS.loading}</p>
              <SkeletonRows count={3} />
            </section>
          ) : (
            <>
              {isRefetchError ? (
                <ReadProblem
                  title={NEEDS_YOU_WORDS.refreshFailed}
                  body={NEEDS_YOU_WORDS.saved}
                  error={error}
                  name={words.name}
                  onRetry={() => void refetch()}
                  onAsk={act.askAboutRead}
                />
              ) : view.unchecked ? (
                <p className={styles.unchecked} role="status">
                  <span>{NEEDS_YOU_WORDS.unchecked}</span>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.quiet)}
                    onClick={() => void refetch()}
                  >
                    {NEEDS_YOU_WORDS.retry}
                  </button>
                </p>
              ) : null}
              {view.empty ? (
                <DayOff title={NEEDS_YOU_WORDS.empty} name={words.name}>
                  <p className={styles.readBody}>{NEEDS_YOU_WORDS.emptyBody}</p>
                  <div className={cx(styles.recovery, styles.dayOffActions)}>
                    <button type="button" className={styles.btn} onClick={() => navigateHref('/chat')}>
                      {NEEDS_YOU_WORDS.backToChat}
                    </button>
                  </div>
                </DayOff>
              ) : youEmpty ? (
                <DayOff title={NEEDS_YOU_WORDS.nothing} name={words.name} />
              ) : null}
              {listed.map((group) => (
                <Group
                  key={group.key}
                  group={group}
                  burrow={burrow}
                  timeZone={timeZone}
                  name={words.name}
                  focus={focus}
                  busy={act.busy}
                  onPress={act.press}
                  onReply={act.replyAhead}
                  cardFor={group.key === 'you' ? rowCard : undefined}
                  footer={group.key === 'you' ? view.notShown : null}
                />
              ))}
            </>
          )}
          {/* The homes this browser is on, as each says now, with the ways into their pages; nothing without one. */}
          <HomesNow />
          {/* What needs the person at home, when they turned it on: its own card, never in this Whombat's count. */}
          <HomeIssues exclude={homesNow} />
        </div>
      </div>
      {settled ? (
        <SettledBar
          group={settled}
          burrow={burrow}
          timeZone={timeZone}
          name={words.name}
          focus={focus}
          busy={act.busy}
          onPress={act.press}
        />
      ) : null}
    </div>
  );
}

/**
 * Settled, pinned to the bottom of the screen (inbox.md IBX-09): one flush 44px bar under the list, “Settled · 3”, which
 * opens upward into its rows (their own scroll, at most about half the screen), or, with nothing settled, into the line
 * that says what it is for. It sits below the list, never over a row. A link to a settled item (`?item=`) opens it.
 */
function SettledBar({
  group,
  burrow,
  timeZone,
  name,
  focus,
  busy,
  onPress,
  renderRow,
}: {
  group: NeedsYouListGroupView;
  burrow: string;
  timeZone: string;
  name: string;
  focus: string | null;
  busy: string | null;
  onPress: (row: NeedsYouListRow, button: NeedsYouButton) => void;
  /** Draws each row itself (All Whombats), as `Group`'s. */
  renderRow?: RenderRow;
}) {
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const holdsFocus = group.rows.some((r) => r.id === focus);
  const [open, setOpen] = useState(holdsFocus);
  useEffect(() => {
    if (holdsFocus) setOpen(true);
  }, [holdsFocus]);
  const empty = group.rows.length === 0;
  const id = 'needs-you-settled';
  return (
    <section
      className={styles.settled}
      aria-label={group.label}
      data-needs-you-group={group.key}
      data-open={open || undefined}
    >
      {open ? (
        <div id={`${id}-rows`} className={styles.settledBody}>
          {empty ? (
            <p className={cx(styles.settledInner, styles.settledNone)}>{NEEDS_YOU_WORDS.noneSettled}</p>
          ) : (
            <div className={cx(styles.settledInner, styles.rows)}>
              {group.rows.map((row) =>
                renderRow ? (
                  <Fragment key={row.id}>{renderRow(row, row.id === focus)}</Fragment>
                ) : (
                  <Row
                    key={row.id}
                    row={row}
                    burrow={burrow}
                    timeZone={timeZone}
                    name={name}
                    focused={row.id === focus}
                    busy={busy === row.id}
                    onPress={(b) => onPress(row, b)}
                  />
                ),
              )}
            </div>
          )}
        </div>
      ) : null}
      <div className={styles.settledBar}>
        <button
          type="button"
          className={styles.settledHead}
          aria-expanded={open}
          aria-controls={`${id}-rows`}
          onClick={() => setOpen(!open)}
        >
          <span className={styles.settledTitle}>{group.label}</span>
          {/* No “0”: an empty Settled is just its name. */}
          {empty ? null : (
            <>
              <span className={styles.settledDot} aria-hidden="true">
                ·
              </span>
              <span className={styles.settledCount}>{group.rows.length}</span>
            </>
          )}
          <span className={styles.spacer} />
          {!empty ? (
            <span className={styles.settledFold}>{open ? group.fold?.hide : group.fold?.show}</span>
          ) : null}
          <Icon icon={open ? ChevronDown : ChevronUp} size={15} />
        </button>
      </div>
    </section>
  );
}

/** A group's card: its heading and count, its rows; Heads-ups and Settled folded under one row until opened. */
/**
 * Nothing needs the person: Dusty's day off, a different painting each day (the same for everyone that day), with what
 * he does today under the words. It is read once, so the page doesn't change while someone looks at it.
 */
function DayOff({ title, name, children }: { title: string; name: string; children?: ReactNode }) {
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const [figure] = useState(() => dailyFigureAt(new Date()));
  return (
    <section
      className={cx(home.card, styles.readState, styles.dayOff)}
      data-needs-you="empty"
      data-daily={figure}
    >
      <DustyFigure pose={figure} className={styles.dayOffFigure} />
      <h2 className={styles.readTitle}>{title}</h2>
      <p className={styles.dayOffLine}>{NEEDS_YOU_WORDS.daily(figure, { name })}</p>
      {children}
    </section>
  );
}

function Group({
  group,
  burrow,
  timeZone,
  name,
  focus,
  busy,
  onPress,
  onReply,
  cardFor,
  footer = null,
  renderRow,
}: {
  group: NeedsYouListGroupView;
  burrow: string;
  timeZone: string;
  name: string;
  focus: string | null;
  busy: string | null;
  onPress: (row: NeedsYouListRow, button: NeedsYouButton) => void;
  onReply?: (row: NeedsYouListRow, text: string) => Promise<boolean>;
  /** The Dusty card a row about one thing shows (Needs you's rows only). */
  cardFor?: (row: NeedsYouListRow) => ThingCard | null;
  /** A line under the rows: how many more need the person than the list holds. */
  footer?: string | null;
  /** Draws each row itself (All Whombats: each row on its own Whombat); the other row props are then unused. */
  renderRow?: RenderRow;
}) {
  const holdsFocus = group.rows.some((r) => r.id === focus);
  // Unfolded by the person (or a link to one of its rows); until then as the group says, so an empty Settled that gets
  // its first row folds it.
  const [opened, setOpened] = useState<boolean | null>(holdsFocus ? true : null);
  useEffect(() => {
    if (holdsFocus) setOpened(true);
  }, [holdsFocus]);
  const open = opened ?? !group.folded;
  const id = `needs-you-${group.key}`;
  return (
    <section className={cx(home.card, styles.group)} aria-labelledby={id} data-needs-you-group={group.key}>
      <header className={styles.head}>
        <h2 id={id}>{group.label}</h2>
        {group.count ? <span className={styles.count}>{group.count}</span> : null}
      </header>
      {group.fold ? (
        <button
          type="button"
          className={styles.fold}
          aria-expanded={open}
          aria-controls={`${id}-rows`}
          onClick={() => setOpened(!open)}
        >
          <Icon icon={open ? ChevronDown : ChevronRight} size={15} />
          {open ? group.fold.hide : group.fold.show}
        </button>
      ) : null}
      {open ? (
        <div id={`${id}-rows`} className={styles.rows}>
          {group.rows.map((row) =>
            renderRow ? (
              <Fragment key={row.id}>{renderRow(row, row.id === focus)}</Fragment>
            ) : (
              <Row
                key={row.id}
                row={row}
                burrow={burrow}
                timeZone={timeZone}
                name={name}
                focused={row.id === focus}
                busy={busy === row.id}
                onPress={(b) => onPress(row, b)}
                onReply={onReply ? (text) => onReply(row, text) : undefined}
                thing={cardFor?.(row) ?? null}
              />
            ),
          )}
          {footer ? <p className={styles.notShown}>{footer}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function Row({
  row,
  burrow,
  timeZone,
  name,
  focused,
  busy,
  onPress,
  onReply,
  thing = null,
  whombat = null,
}: {
  row: NeedsYouListRow;
  burrow: string;
  timeZone: string;
  name: string;
  focused: boolean;
  busy: boolean;
  onPress: (button: NeedsYouButton) => void;
  onReply?: (text: string) => Promise<boolean>;
  /** The Dusty card of the thing it is about. */
  thing?: ThingCard | null;
  /** The Whombat it is on, at the start of its line (All Whombats). */
  whombat?: RowWhombat | null;
}) {
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const { t, tag: uiLocale } = useWebI18n();
  const ref = useRef<HTMLElement>(null);
  const passkey = useBackupPasskeyTap();
  const hasPasskey = row.buttons.some((b) => isPasskeyButton(row.item.href, b));
  const linkProps = useThingLinkProps(burrow);
  // A push or a link that names it: in view, marked.
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center' });
  }, [focused]);
  const fixed = row.says?.fixed ?? false;
  // What isn't working has the one loud cue, its tile; everything else is calm.
  const bad = !fixed && row.group === 'you' && row.tone === 'bad';
  const shown = row.buttons.filter((b) => !b.more);
  const more = needsYouMore(row, uiLocale);
  // Two Whombats can use the same item id.
  const headId = useId();
  const title = whombat?.label(row.title) ?? row.title;
  const meta = [row.meta, row.state].filter(Boolean).join(' · ');
  // An approval is the one approval card, its facts and exact later time before its answers (approval-card.md).
  const card =
    row.group === 'you' ? needsYouApprovalCard(row, { timeZone, assistant: name, locale: uiLocale }) : null;
  if (card)
    return (
      <ApprovalRow
        ref={ref}
        row={row}
        burrow={burrow}
        card={card}
        focused={focused}
        busy={busy}
        onPress={onPress}
        whombat={whombat}
      />
    );
  return (
    <article
      ref={ref}
      className={styles.row}
      aria-labelledby={whombat ? undefined : headId}
      aria-label={whombat ? title : undefined}
      data-needs-you-item={row.id}
      data-research={row.says ? row.says.state : undefined}
      data-tone={bad ? 'bad' : fixed ? 'ok' : undefined}
      data-focused={focused || undefined}
      data-thing-card={thing ? '' : undefined}
    >
      <div className={styles.tile} aria-hidden="true">
        <Icon icon={fixed ? Check : bad ? TriangleAlert : GLYPHS[row.glyph]} size={16} />
      </div>
      <div className={styles.text}>
        <h3 id={headId} className={styles.title}>
          {row.href ? (
            <AppLink
              href={whombat?.href(row.href) ?? row.href}
              {...linkProps(row.href)}
              className={styles.titleLink}
              aria-label={whombat ? title : undefined}
              onClick={whombat?.follow(row.href)}
            >
              {hasPasskey ? (passkey?.view?.title ?? row.title) : row.title}
            </AppLink>
          ) : hasPasskey ? (
            (passkey?.view?.title ?? row.title)
          ) : (
            row.title
          )}
        </h3>
        {row.body ? <p className={styles.body}>{row.body}</p> : null}
        {row.item.ahead?.sources.length ? <AheadSources sources={row.item.ahead.sources} /> : null}
        {meta || whombat ? (
          <p className={styles.meta}>
            {whombat?.tag}
            {whombat && meta ? ' · ' : null}
            {meta}
          </p>
        ) : null}
        {row.item.kind === 'ahead' && row.item.ahead && row.group === 'you' && onReply ? (
          <AheadReplyForm name={name} whombat={whombat} disabled={busy} onSubmit={onReply} />
        ) : null}
        {hasPasskey && passkey?.note ? (
          <p className={styles.feedback} role="status">
            {passkey.note}
          </p>
        ) : null}
        {row.says ? <LookSays view={row.says} name={name} className={styles.says} /> : null}
      </div>
      <DustyCard card={thing} small className={styles.thingCard} />
      {row.buttons.length ? (
        <div className={styles.actions} data-row-actions="">
          {shown.map((b) => (
            <button
              key={b.id}
              type="button"
              className={cx(
                styles.btn,
                b.look === 'primary' && styles.primary,
                b.look === 'quiet' && styles.quiet,
                b.kind === 'reply' && styles.answer,
              )}
              disabled={
                busy ||
                (isPasskeyButton(row.item.href, b) &&
                  !!passkey &&
                  (passkey.busy || (!passkey.view && !passkey.loadError)))
              }
              aria-label={whombat?.label(
                isPasskeyButton(row.item.href, b) && passkey ? passkey.label : b.label,
              )}
              onClick={() => onPress(b)}
            >
              {b.kind === 'settle' ? <Icon icon={Check} size={15} /> : null}
              {isPasskeyButton(row.item.href, b) && passkey ? passkey.label : b.label}
            </button>
          ))}
          {more.length ? (
            <MenuButton
              label={t('needsYou.moreFor', {
                more: NEEDS_YOU_WORDS.more,
                title: whombat?.label(row.title) ?? row.title,
              })}
              className={cx(styles.btn, styles.more)}
              disabled={busy}
              items={more.map((b) => ({ label: b.label, onSelect: () => onPress(b) }))}
            >
              <Icon icon={Ellipsis} size={16} />
            </MenuButton>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

/** Verified sources on a Looks ahead Inbox finding: web pages as external links, private sources as plain text. */
function AheadSources({ sources }: { sources: readonly AheadNamedSource[] }) {
  return (
    <p className={styles.sources}>
      {sources.map((s, i) => (
        <span key={`${s.label}-${s.url ?? i}`}>
          {i > 0 ? ' · ' : null}
          {s.url ? (
            <a href={s.url} target="_blank" rel="noopener noreferrer" className={styles.sourceLink}>
              {s.label}
            </a>
          ) : (
            s.label
          )}
        </span>
      ))}
    </p>
  );
}

/** Inline reply box on an open Looks ahead Inbox finding: submitting promotes the finding into a Chat thread. */
function AheadReplyForm({
  name,
  whombat,
  disabled,
  onSubmit,
}: {
  name: string;
  whombat: RowWhombat | null;
  disabled: boolean;
  onSubmit: (text: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState('');
  const trimmed = draft.trim();
  const { tag: locale } = useWebI18n();
  const placeholder = whombat
    ? replyOnPlaceholder(name, whombat.name, locale)
    : LOOKS_AHEAD_WORDS.replyPlaceholder(name);
  return (
    <form
      className={styles.replyForm}
      onSubmit={(e) => {
        e.preventDefault();
        if (!trimmed || disabled) return;
        void onSubmit(trimmed).then((ok) => {
          if (ok) setDraft('');
        });
      }}
    >
      <input
        type="text"
        className={styles.replyInput}
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button
        type="submit"
        className={styles.replySend}
        disabled={disabled || !trimmed}
        aria-label={whombat?.label(LOOKS_AHEAD_WORDS.sendReply) ?? LOOKS_AHEAD_WORDS.sendReply}
      >
        <Icon icon={ArrowUp} size={15} />
      </button>
    </form>
  );
}

/** An approval in the Inbox: the approval card with the row's answers, and its More under it. */
function ApprovalRow({
  ref,
  row,
  burrow,
  card,
  focused,
  busy,
  onPress,
  whombat = null,
}: {
  ref: RefObject<HTMLElement | null>;
  row: NeedsYouListRow;
  burrow: string;
  card: NeedsYouApprovalCard;
  focused: boolean;
  busy: boolean;
  onPress: (button: NeedsYouButton) => void;
  whombat?: RowWhombat | null;
}) {
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const { t, tag: uiLocale } = useWebI18n();
  const more = needsYouMore(row, uiLocale);
  const number = row.item.approvalNumber;
  const mayHaveGoneThrough = useUnknownAnswer(burrow, number);
  const check = useAskToCheck(burrow, row.title, whombat?.activate);
  const updateSearch = useSearchUpdate();
  // The assistant's draft report: Edit opens the form with it, as on its card in Chat. Too long to read here, it
  // offers no yes: Open approval shows all of it, where it can be sent, beside the answers (as on the phone). So does a
  // card Whombat answers only where every line shows (a Finance card): its Open becomes Open approval, here.
  const draftId = teamReportDraftOfHref(row.item.href);
  const navigate = useNavigateHref();
  // An approval number means something only on the Whombat that asked.
  const showApproval = () => {
    if (whombat) whombat.open(`/inbox?approval=${number}`);
    else void updateSearch((prev) => ({ ...prev, approval: number }));
  };
  const openApproval =
    number && !row.buttons.some((b) => b.action?.kind === 'approve')
      ? {
          id: 'open_approval',
          label: NEEDS_YOU_WORDS.openApproval,
          onSelect: showApproval,
        }
      : null;
  return (
    <article
      ref={ref}
      className={cx(styles.row, styles.approvalRow)}
      aria-label={whombat?.label(row.title) ?? row.title}
      data-needs-you-item={row.id}
      data-focused={focused || undefined}
    >
      <AskCard
        level={3}
        facts={card}
        asker={whombat?.tag}
        pending
        busy={busy}
        answers={[
          ...row.buttons
            .filter((b) => !b.more && !(openApproval && b.action?.kind === 'open'))
            .map((b) => ({ id: b.id, label: b.label, onSelect: () => onPress(b) })),
          ...(openApproval ? [openApproval] : []),
        ]}
        unknown={mayHaveGoneThrough ? check : null}
        className={styles.approvalCard}
        edit={
          draftId
            ? {
                label: teamReportWords(uiLocale).edit,
                href: whombat?.href(teamReportDraftPath(draftId)) ?? teamReportDraftPath(draftId),
                onNavigate: whombat ? () => whombat.open(teamReportDraftPath(draftId)) : navigate,
              }
            : undefined
        }
        details={
          number && !openApproval ? (
            <div>
              <button type="button" className={styles.btn} onClick={showApproval}>
                {NEEDS_YOU_WORDS.openApproval}
              </button>
            </div>
          ) : null
        }
      />
      {more.length ? (
        <div className={styles.approvalMore} data-row-actions="">
          <MenuButton
            label={t('needsYou.moreFor', {
              more: NEEDS_YOU_WORDS.more,
              title: whombat?.label(row.title) ?? row.title,
            })}
            className={cx(styles.btn, styles.more)}
            disabled={busy}
            items={more.map((b) => ({ label: b.label, onSelect: () => onPress(b) }))}
          >
            <Icon icon={Ellipsis} size={16} />
          </MenuButton>
        </div>
      ) : null}
    </article>
  );
}

/** The list couldn't be read (or refreshed): what shows, Try again (it only reads), Ask {assistant}, More detail. */
function ReadProblem({
  title,
  body,
  error,
  name,
  onRetry,
  onAsk,
}: {
  title: string;
  body: string;
  error: unknown;
  name: string;
  onRetry: () => void;
  onAsk: () => void;
}) {
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const detail = error instanceof Error ? error.message : null;
  return (
    <section className={cx(home.card, styles.readState)} role="status">
      <h2 className={cx(styles.readTitle, styles.problem)}>{title}</h2>
      <p className={styles.readBody}>{body}</p>
      <div className={styles.recovery}>
        <button type="button" className={styles.btn} onClick={onRetry}>
          {NEEDS_YOU_WORDS.retry}
        </button>
        <button type="button" className={styles.btn} onClick={onAsk}>
          {NEEDS_YOU_WORDS.ask({ name })}
        </button>
      </div>
      {detail ? (
        <details className={styles.detail}>
          <summary>{NEEDS_YOU_WORDS.moreDetail}</summary>
          <p>{detail}</p>
        </details>
      ) : null}
    </section>
  );
}

function isPasskeyButton(href: string | null | undefined, button: NeedsYouButton): boolean {
  const target = button.kind === 'see' ? href : button.action?.kind === 'open' ? button.action.href : null;
  return !!target && isBackupPasskeyHref(target);
}

/** A refusal's words stay up long enough to read. */
const FAILED_TOAST_MS = 6000;
/** Settle's Undo stays a little longer than other toasts: the row has just gone, the person may want it back. */
const SETTLE_TOAST_MS = 8000;

/**
 * Where focus goes once a row leaves the list: the first button of the row after it (or before it, at the end), so a
 * keyboard can settle one row after another.
 */
function focusAfter(id: string, device?: string): () => void {
  const box = device ? `[data-box="${CSS.escape(device)}"] ` : '';
  const row = document.querySelector(`${box}[data-needs-you-item="${CSS.escape(id)}"]`);
  // In the mixed list a wrapper owns the Whombat and two siblings can share an item id.
  const entry = device ? row?.closest('[data-box]') : row;
  const target = entry?.nextElementSibling ?? entry?.previousElementSibling;
  return () => {
    (
      target?.querySelector<HTMLElement>('[data-row-actions] button') ??
      target?.querySelector<HTMLElement>('a')
    )?.focus();
  };
}

/**
 * What the list's buttons do: Needs you's own (approve, tonight, decline, open, Remind me tomorrow, the step) through
 * Home's actions; Settle with Undo; *Ask {assistant} to handle it* (the thing handed over, `looks.handle`; with nothing
 * to look into there, the question in the thing's own thread); *Talk to {assistant} about it* (a thread it opens with
 * the item, `needsYou.discuss`; an older Whombat: the question in the thing's thread); Stop watching this (with Undo);
 * Bring it back.
 */
function useListActions(
  burrow: string,
  timeZone: string,
  words: { name: string; Name: string },
  whombat?: RowWhombat,
) {
  const { tag: uiLocale } = useWebI18n();
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigateHref();
  const navigateHref = whombat?.open ?? navigate;
  const backupPasskey = useBackupPasskeyTap();
  const actions = useNeedsYouActions(burrow, timeZone);
  const start = useStartChat(burrow);
  const back = useBringBackWatch(burrow);
  const stopWatching = useStopWatchingNeedsYou(burrow);
  const settling = useIgnoreNeedsYou(burrow);
  const answer = useAnswerFromInbox(burrow);
  const discuss = useDiscussNeedsYou(burrow);
  const promoteAhead = usePromoteAhead(burrow);
  const aheadFeedback = useAheadFeedback(burrow);
  const updateLooksAhead = useUpdateLooksAhead(burrow);
  // Handed over: the row moves to the assistant's group at once; with nothing to look into, the question instead.
  const handling = useRef<{ text: string; subject: NeedsYouListRow['item']['subject'] } | null>(null);
  // Handed over: its thread opens, where the assistant works on it (backup-places.md BPL-15); without one, a toast.
  const handle = useHandleLook(burrow, (outcome, thread) => {
    const asked = handling.current;
    handling.current = null;
    setBusy(null);
    const open = outcome === 'ok' ? threadToOpen(thread) : null;
    if (open) navigateHref(open);
    else if (outcome === 'ok') toast.show(NEEDS_YOU_WORDS.handling(words));
    else if (outcome === 'ask' && asked) void ask(asked.text, asked.subject ?? null);
    else toast.show(NEEDS_YOU_WORDS.failed);
  });
  const [busy, setBusy] = useState<string | null>(null);

  /** The question in the thing's own thread (a new one only when it has none), then that thread. */
  const ask = async (
    text: string,
    subject: NeedsYouListRow['item']['subject'] | null,
    reuseThread = true,
  ) => {
    const result = await start.mutateAsync({ text, subject, reuseThread });
    if (result.status === 'ok') navigateHref(startedChatPath(result.data));
    else toast.show(NEEDS_YOU_WORDS.failed);
  };

  /** Reply directly to a Looks ahead finding from the Inbox: promotes to Chat and wakes the assistant. */
  const replyAhead = async (row: NeedsYouListRow, text: string): Promise<boolean> => {
    const checkId = row.item.ahead?.checkId;
    if (!checkId) return false;
    setBusy(row.id);
    try {
      const result = await promoteAhead.mutateAsync({ checkId, text });
      if (result.status === 'ok') {
        navigateHref(startedChatPath(result.data));
        return true;
      }
      toast.show(commitOutcomeText(result, uiLocale) ?? NEEDS_YOU_WORDS.failed, {
        duration: FAILED_TOAST_MS,
      });
      return false;
    } catch {
      toast.show(NEEDS_YOU_WORDS.failed);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const press = (row: NeedsYouListRow, button: NeedsYouButton) => {
    const { item } = row;
    if (backupPasskey && isPasskeyButton(item.href, button)) {
      void backupPasskey();
      return;
    }
    const intent = needsYouListIntent(item, button, Date.now(), timeZone, uiLocale);
    if (!intent) return;
    // What hands work over waits on its row until its thread opens (backup-places.md BPL-15).
    const toThread = needsYouButtonGoes(button) === 'thread';
    switch (intent.type) {
      case 'fix':
        if (item.research) actions.fix(item.research, row.id);
        return;
      case 'open':
        // Setup stays in this click so the browser can open its passkey prompt.
        if (backupPasskey && isBackupPasskeyHref(intent.href)) {
          void backupPasskey().then(({ note }) => note && toast.show(note));
          return;
        }
        navigateHref(intent.href);
        return;
      case 'action': {
        const action = needsYouIntent(item, intent.action, Date.now(), timeZone);
        if (action.type === 'open') navigateHref(action.href);
        else if (whombat && action.type === 'investigate') {
          setBusy(row.id);
          void ask(action.text, action.subject, false)
            .catch(() => toast.show(NEEDS_YOU_WORDS.failed))
            .finally(() => setBusy(null));
        } else void actions.run(row.id, item.ref, action);
        return;
      }
      case 'snooze':
        void actions.run(row.id, item.ref, { type: 'snooze', ref: intent.ref, until: intent.until });
        return;
      case 'handle':
        handling.current = { text: intent.text, subject: intent.subject };
        if (toThread) setBusy(row.id);
        handle.mutate(intent.key);
        return;
      case 'reply': {
        // The answer goes where the question was asked (its thread, or a task chat itself); the person stays here, the
        // toast opens that place.
        const { href } = intent;
        const moveFocus = focusAfter(row.id, whombat?.device);
        const sent = answer.mutateAsync({
          ref: item.ref,
          conversationId: intent.conversationId,
          ...(intent.threadRootId ? { threadRootId: intent.threadRootId } : {}),
          text: intent.text,
          ...(intent.question ? { question: intent.question } : {}),
        });
        moveFocus();
        sent.then(
          (result) =>
            result.status === 'ok'
              ? toast.show(NEEDS_YOU_WORDS.answered(words), {
                  ...(href
                    ? { action: { label: NEEDS_YOU_WORDS.openThread, onAction: () => navigateHref(href) } }
                    : {}),
                })
              : toast.show(commitOutcomeText(result, uiLocale) ?? NEEDS_YOU_WORDS.failed, {
                  duration: FAILED_TOAST_MS,
                }),
          // The Whombat's own words when it refused (a newer question took this one's place).
          (error: unknown) =>
            toast.show(problemText(error, NEEDS_YOU_WORDS.failed, uiLocale), { duration: FAILED_TOAST_MS }),
        );
        return;
      }
      case 'ask':
      case 'talk':
      case 'settle':
      case 'back':
      case 'stop':
      case 'aheadPromote':
      case 'aheadFeedback':
        break;
    }
    setBusy(row.id);
    const run = async () => {
      switch (intent.type) {
        case 'aheadPromote': {
          const result = await promoteAhead.mutateAsync({
            checkId: intent.checkId,
            ...(intent.text ? { text: intent.text } : {}),
          });
          if (result.status === 'ok') navigateHref(startedChatPath(result.data));
          else
            toast.show(commitOutcomeText(result, uiLocale) ?? NEEDS_YOU_WORDS.failed, {
              duration: FAILED_TOAST_MS,
            });
          return;
        }
        case 'aheadFeedback': {
          const moveFocus = focusAfter(row.id, whombat?.device);
          const pending = aheadFeedback.mutateAsync({ checkId: intent.checkId, verdict: intent.verdict });
          moveFocus();
          const result = await pending;
          if (result.status !== 'ok') {
            toast.show(commitOutcomeText(result, uiLocale) ?? NEEDS_YOU_WORDS.failed, {
              duration: FAILED_TOAST_MS,
            });
            return;
          }
          if (intent.verdict === 'not_useful') {
            toast.show(LOOKS_AHEAD_WORDS.markedNotUseful);
          } else if (result.data.stopped === 'matter') {
            toast.show(LOOKS_AHEAD_WORDS.stoppedMatterToast);
          } else {
            toast.show(LOOKS_AHEAD_WORDS.stoppedKindToast(intent.kind), {
              duration: SETTLE_TOAST_MS,
              action: {
                label: NEEDS_YOU_WORDS.undo,
                onAction: () =>
                  void updateLooksAhead.mutateAsync({ kind: intent.kind, on: true }).then(
                    (r) => r.status !== 'ok' && toast.show(NEEDS_YOU_WORDS.failed),
                    () => toast.show(NEEDS_YOU_WORDS.failed),
                  ),
              },
            });
          }
          return;
        }
        case 'settle': {
          const { ref, line } = intent;
          const moveFocus = focusAfter(row.id, whombat?.device);
          const settled = settling.mutateAsync({ ref, ignored: true, line, id: row.id });
          moveFocus();
          const result = await settled;
          if (result.status !== 'ok') {
            toast.show(commitOutcomeText(result, uiLocale) ?? NEEDS_YOU_WORDS.failed, {
              duration: FAILED_TOAST_MS,
            });
            return;
          }
          toast.show(needsYouSettledText(ref, uiLocale), {
            duration: SETTLE_TOAST_MS,
            action: {
              label: NEEDS_YOU_WORDS.undo,
              onAction: () =>
                void settling.mutateAsync({ ref, ignored: false, line }).then(
                  (r) => r.status !== 'ok' && toast.show(NEEDS_YOU_WORDS.failed),
                  () => toast.show(NEEDS_YOU_WORDS.failed),
                ),
            },
          });
          return;
        }
        case 'stop': {
          const { watch } = intent;
          const result = await stopWatching.mutateAsync({ ref: item.ref, watch, watched: false, id: row.id });
          if (result.status !== 'ok') {
            toast.show(commitOutcomeText(result, uiLocale) ?? NEEDS_YOU_WORDS.failed, {
              duration: FAILED_TOAST_MS,
            });
            return;
          }
          toast.show(NEEDS_YOU_WORDS.stopped(watch.name), {
            action: {
              label: NEEDS_YOU_WORDS.undo,
              onAction: () =>
                void stopWatching
                  .mutateAsync({ ref: item.ref, watch, watched: true })
                  .then((r) => {
                    if (r.status !== 'ok')
                      toast.show(commitOutcomeText(r, uiLocale) ?? NEEDS_YOU_WORDS.failed);
                  })
                  .catch((error: unknown) => toast.show(hostErrorInfo(error, uiLocale).message)),
            },
          });
          return;
        }
        case 'ask':
          await ask(intent.text, intent.subject);
          return;
        case 'talk': {
          // A Whombat without it (or an item that just went): the question in the thing's own thread instead.
          const result = await discuss.mutateAsync({ ref: intent.ref }).catch(() => null);
          if (result?.status === 'ok') navigateHref(startedChatPath(result.data));
          else await ask(askText(item, uiLocale), item.subject ?? null);
          return;
        }
        case 'back': {
          const result = await back.mutateAsync({ ref: intent.ref, line: intent.line });
          toast.show(result.status === 'ok' ? NEEDS_YOU_WORDS.backDone : NEEDS_YOU_WORDS.failed);
          void qc.invalidateQueries({ queryKey: queryKeys.scope('home.overview') });
          return;
        }
      }
    };
    run()
      .catch(() => toast.show(NEEDS_YOU_WORDS.failed))
      .finally(() => setBusy(null));
  };

  /** *Ask {assistant}* when the list couldn't be read: a question in a new thread, nothing else sent. */
  const askAboutRead = () =>
    void ask(NEEDS_YOU_WORDS.readFailedAsk, null).catch(() => toast.show(NEEDS_YOU_WORDS.failed));

  return { press, replyAhead, askAboutRead, busy: busy ?? actions.busy };
}

/** The Inbox's parts, for All Whombats' Inbox (unified-app.md): the same groups, rows and buttons, each on its Whombat. */
export {
  DayOff as NeedsYouDayOff,
  Group as NeedsYouGroup,
  Row as NeedsYouRow,
  SettledBar as NeedsYouSettledBar,
  useListActions as useNeedsYouListActions,
};
