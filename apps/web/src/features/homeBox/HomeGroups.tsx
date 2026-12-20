/**
 * Groups on the web's Automations tab (Home API 2.26, `groups`): every group Home reads or writes through, Home
 * Assistant's and the areas Bring in used as well as the owner's own, with what changed since the owner last reviewed
 * it, what Home writes through it now and what waits for the owner first. A group opens in place with its members, what
 * Home sends through it and the automations that use it. The owner approves a change, makes a group from lights,
 * switches and other outputs, changes or removes one of their own; each is previewed first, member by member, with the
 * automations it holds, and only the owner's confirmation of that preview makes it.
 *
 * Shown to the owner alone, in their own session on the home network or the box's own Link (`useHomeGroups`), never to
 * an admin, a member, a Whombat's relayed session or a shared screen. While the session is away or the summary is older
 * than two minutes the card only shows what Home said. `groups.ts` turns the answers into words; this file draws them.
 */
import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type GroupMember,
  type GroupRow,
  HOME_GROUP_READING_MAX,
  type HomeAppApi,
  type HomeConnectionState,
  type HomeGroupCandidate,
  type HomeGroupDraft,
  type HomeGroupDraftProblem,
  type HomeGroupDriftRule,
  type HomeGroupMemberView,
  type HomeGroupNextView,
  type HomeGroupRooms,
  type HomeGroupsShow,
  type HomeGroupsWords,
  type HomeGroupTone,
  homeGroupActionsAccess,
  homeGroupApproveChange,
  homeGroupCandidates,
  homeGroupCandidatesFound,
  homeGroupCreateChange,
  homeGroupDetailView,
  homeGroupDraft,
  homeGroupDraftProblemText,
  homeGroupEditChange,
  homeGroupHelperWord,
  homeGroupPreviewView,
  homeGroupRemoveChange,
  homeGroupRowView,
  homeGroupSavedText,
  homeGroupsReadOnlyText,
  homeGroupsRefusalText,
  homeGroupsShown,
  homeGroupsSummaryView,
  homeGroupsUnavailableText,
  homeGroupsWords,
  LOCAL_GROUP_MEMBERS_MAX,
} from '@whombat/client/home-box-app';
import {
  type HomeGroupChangeState,
  homeGroupActionPlace,
  useHomeGroup,
  useHomeGroupAction,
  useHomeGroupChange,
  useHomeGroupExpansion,
  useHomeGroupMembers,
  useHomeGroups,
  useHomeGroupsList,
} from '@whombat/client/home-box-app/react';
import {
  Boxes,
  Check,
  ChevronDown,
  DoorOpen,
  type LucideIcon,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sigma,
  Trash2,
  TriangleAlert,
  UserRound,
  X,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import { GroupActions, type GroupActionsHere } from './HomeGroupActions';
import g from './HomeGroups.module.css';
import e from './HomeRuleEditor.module.css';
import { useEditorChoices } from './HomeRuleEditorFields';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshopHelpers.module.css';
import { homeRulePath } from './homeParts';
import { useHomeRulesHere } from './homeRulesContext';

type OpenSession = Extract<HomeConnectionState, { phase: 'open' }>;
type Change = ReturnType<typeof useHomeGroupChange>;

const SOURCE_ICONS: Record<GroupRow['source'], LucideIcon> = {
  group: Boxes,
  aggregate: Sigma,
  area: DoorOpen,
  local: UserRound,
};
const TONE_CHIP: Record<HomeGroupTone, string | undefined> = {
  ok: styles.chipOk,
  warn: styles.chipWarn,
  plain: undefined,
};

/** Where the groups card starts, for a link that brings the keyboard to it. */
export const HOME_GROUPS_ANCHOR = 'home-groups';

/**
 * The groups card for the Home box the Automations tab is about; nothing for anyone but the owner, through a Whombat,
 * or on a Home box below 2.26. Mount it on the tab inside `HomeRulesProvider`.
 */
export function HomeGroups() {
  const here = useHomeBoxHere();
  const r = useHomeRulesHere();
  const { language } = useWebI18n();
  const locale = r?.o.locale ?? language;
  const timeZone = r?.o.timeZone;
  const o = useMemo<HomeViewOptions>(
    () => ({ locale, ...(timeZone ? { timeZone } : {}) }),
    [locale, timeZone],
  );
  // Remembered while the session is away, so the owner still reads what Home said during a short drop.
  const last = useRef<(Pick<OpenSession, 'route'> & { box: string; person: string }) | null>(null);
  if (last.current?.box !== here?.box) last.current = null;
  // A held preview belongs to the person who asked for it: without one, nothing is offered.
  const you = here?.state.phase === 'open' ? (here.state.you as { person?: string } | null) : null;
  if (here?.state.phase === 'open' && you?.person)
    last.current = { box: here.box, route: here.state.route, person: you.person };
  if (!here || !r || !last.current) return null;
  if (!homeGroupsShown({ api: here.version, role: here.role, route: last.current.route })) return null;
  return (
    <GroupsWithChoices
      key={`${here.box}:${last.current.person}`}
      app={r.app}
      box={here.box}
      person={last.current.person}
      base={r.base}
      version={here.version}
      route={last.current.route}
      connected={here.state.phase === 'open'}
      rooms={r.rooms}
      rules={r.rules.data?.rules ?? NO_RULES}
      o={o}
    />
  );
}

const NO_RULES: readonly HomeGroupDriftRule[] = [];

/** The outputs the owner may put in a group, from the devices the automation editors pick from. */
function GroupsWithChoices(props: Omit<Parameters<typeof GroupsCard>[0], 'candidates'>) {
  const choices = useEditorChoices();
  const candidates = useMemo(() => homeGroupCandidates(choices, props.o), [choices, props.o]);
  return <GroupsCard {...props} candidates={candidates} />;
}

/** The button that opened a panel gets the keyboard back when it closes, instead of the page's top. */
function useFocusBack<T extends HTMLElement>(open: boolean) {
  const back = useRef<T>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) back.current?.focus();
    was.current = open;
  }, [open]);
  return back;
}

/** What is open in the card: a group's details, the form for a new group, or the form changing one. */
type Open = { kind: 'detail'; group: string } | { kind: 'create' } | { kind: 'edit'; group: string } | null;

interface Card {
  app: HomeAppApi;
  base: string;
  o: HomeViewOptions;
  w: HomeGroupsWords;
  rooms: HomeGroupRooms;
  roomList: readonly { id: string; name: string }[];
  candidates: readonly HomeGroupCandidate[];
  /** The owner may preview and confirm now. */
  choose: boolean;
  revision: number;
  change: Change;
  /** A group's commands (2.29); null below it, or where the owner may not use them. */
  actions: GroupActionsHere | null;
}

export function GroupsCard({
  app,
  box,
  person,
  base,
  version,
  route,
  connected,
  rooms: roomList,
  candidates,
  rules = NO_RULES,
  o,
}: {
  app: HomeAppApi;
  box: string;
  person: string;
  base: string;
  version: OpenSession['api'] | null;
  route: OpenSession['route'];
  connected: boolean;
  rooms: readonly { id: string; name: string }[];
  /** What the owner may choose as members (`homeGroupCandidates`). */
  candidates: readonly HomeGroupCandidate[];
  /** Every automation, for comparing one with a group (2.29). */
  rules?: readonly HomeGroupDriftRule[];
  o: HomeViewOptions;
}) {
  const id = useId();
  const w = useMemo(() => homeGroupsWords(o.locale), [o.locale]);
  const groups = useHomeGroups(app, { version, role: 'owner', route, connected });
  const change = useHomeGroupChange(app, { box, person });
  const command = useHomeGroupAction(app, { box, person });
  const steps = useHomeGroupExpansion(app, { box, person });
  const rooms = useMemo(() => new Map(roomList.map((r) => [r.id, r.name])), [roomList]);
  const names = useMemo(() => new Map(candidates.map((cand) => [cand.value, cand.name])), [candidates]);
  const actionsAccess = homeGroupActionsAccess(version, { role: 'owner', route, connected });
  const access = groups.access;
  const shown = access.view === 'groups';
  const summary = shown ? homeGroupsSummaryView(access.summary, { ...o, now: new Date(groups.now) }) : null;
  const [show, setShow] = useState<HomeGroupsShow | null>(null);
  const showing: HomeGroupsShow = show ?? (summary && summary.waiting > 0 ? 'attention' : 'all');
  const list = useHomeGroupsList(app, showing, shown ? access.summary.revision : null, shown);
  const [open, setOpen] = useState<Open>(null);
  const newBack = useFocusBack<HTMLButtonElement>(open?.kind === 'create');
  const choose = shown && access.choose;
  const card: Card | null = shown
    ? {
        app,
        base,
        o: { ...o, now: new Date(groups.now) },
        w,
        rooms,
        roomList,
        candidates,
        choose,
        revision: list.revision ?? access.summary.revision,
        change,
        actions:
          actionsAccess.view === 'shown'
            ? {
                app,
                base,
                o: { ...o, now: new Date(groups.now) },
                rooms,
                access: actionsAccess,
                choose,
                command,
                steps,
                rules,
                names,
              }
            : null,
      }
    : null;
  // A confirmation that got no answer before the page closed is shown again where it was made, so Try again is there.
  const lostAt = change.state.status === 'lost' ? flowPlace(change.state) : null;
  useEffect(() => {
    if (lostAt === null) return;
    if (lostAt !== 'create') setShow((now) => now ?? 'all');
    setOpen((now) => now ?? (lostAt === 'create' ? { kind: 'create' } : { kind: 'detail', group: lostAt }));
  }, [lostAt]);
  // A command that got no answer before the page closed is shown again under its group, so Try again is there.
  const commandLostAt = command.state.status === 'lost' ? homeGroupActionPlace(command.state) : null;
  useEffect(() => {
    if (commandLostAt === null) return;
    setShow((now) => now ?? 'all');
    setOpen((now) => now ?? { kind: 'detail', group: commandLostAt });
  }, [commandLostAt]);
  // A saved change closes what it came from, so the list shows the group as it is now.
  const saved = change.state.status === 'saved' ? change.state : null;
  useEffect(() => {
    if (!saved) return;
    setOpen((now) => (now?.kind === 'create' || now?.kind === 'edit' ? null : now));
    if (saved.change.kind === 'remove') setOpen(null);
  }, [saved]);
  if (access.view === 'older') return null;
  const unavailable = access.view === 'unavailable' ? homeGroupsUnavailableText(access.why, o) : null;
  if (access.view === 'unavailable' && unavailable === null) return null;
  const flowAt = flowPlace(change.state);
  const readOnly = shown ? homeGroupsReadOnlyText(access, { ...o, now: new Date(groups.now) }) : null;
  return (
    <section
      id={HOME_GROUPS_ANCHOR}
      tabIndex={-1}
      className={cx(styles.card, g.card)}
      aria-labelledby={`${id}-title`}
      data-home-groups=""
    >
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Boxes} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.title}</h3>
          <small>{w.sub}</small>
        </div>
        {shown ? (
          <div className={styles.chEnd}>
            <button
              ref={newBack}
              type="button"
              className={cx(styles.btn, styles.small, x.pri)}
              onClick={() => {
                change.reset();
                setOpen({ kind: 'create' });
              }}
              disabled={!choose || change.busy || open?.kind === 'create' || !summary?.roomForLocal}
              aria-expanded={open?.kind === 'create'}
              data-home-groups-new=""
            >
              <Icon icon={Plus} size={15} />
              {w.newGroup}
            </button>
          </div>
        ) : null}
      </div>
      <Outcome change={change} w={w} o={o} />
      {groups.loading ? (
        <p className={cx(s.quiet, s.pad)} role="status">
          <i className={c.spin} aria-hidden="true" />
          {w.access.loading}
        </p>
      ) : groups.error && !shown ? (
        <p className={cx(x.note, s.padNote)} role="alert" data-home-groups-error="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{w.access.error}</span>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            onClick={groups.readAgain}
          >
            {w.access.retry}
          </button>
        </p>
      ) : unavailable ? (
        <p
          className={cx(s.quiet, s.pad)}
          data-home-groups-unavailable={access.view === 'unavailable' ? access.why : ''}
        >
          {unavailable}
        </p>
      ) : null}
      {card && summary ? (
        <>
          <div className={g.summary} data-home-groups-summary="">
            <p className={g.checked}>{summary.checked}</p>
            {summary.counts.length > 0 ? (
              <ul className={g.counts}>
                {summary.counts.map((n) => (
                  <li
                    key={n.key}
                    className={cx(styles.chip, n.warn && styles.chipWarn)}
                    data-home-groups-count={n.key}
                  >
                    {n.text}
                  </li>
                ))}
              </ul>
            ) : null}
            {summary.quiet ? <p className={g.quietLine}>{summary.quiet}</p> : null}
          </div>
          {readOnly ? (
            <p
              className={cx(x.note, s.padNote)}
              data-home-groups-read-only={access.view === 'groups' ? (access.readOnly ?? '') : ''}
            >
              <Icon icon={RefreshCw} size={15} />
              <span>{readOnly}</span>
              {connected ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.ghost)}
                  onClick={groups.readAgain}
                  disabled={groups.reading}
                  data-home-groups-read-again=""
                >
                  {w.access.readAgain}
                </button>
              ) : null}
            </p>
          ) : null}
          {summary.unreadable ? (
            <p className={cx(x.note, s.padNote)} role="alert" data-home-groups-unreadable="">
              <Icon icon={TriangleAlert} size={15} />
              <span>{summary.unreadable}</span>
            </p>
          ) : null}
          {open?.kind === 'create' ? (
            <div className={s.formWrap}>
              {flowAt === 'create' ? (
                <PreviewPanel
                  card={card}
                  onBack={() => change.reset()}
                  onClose={() => {
                    change.reset();
                    setOpen(null);
                  }}
                />
              ) : (
                <GroupForm card={card} editing={null} onClose={() => setOpen(null)} />
              )}
            </div>
          ) : null}
          {summary.total > 0 ? (
            <div className={g.show}>
              <SegmentedControl
                label={w.show.label}
                role="radiogroup"
                className={g.showSwitch}
                value={showing}
                onChange={(v) => setShow(v)}
                options={[
                  { value: 'attention', label: w.show.attention },
                  { value: 'all', label: w.show.all },
                  { value: 'local', label: w.show.local },
                ]}
              />
            </div>
          ) : null}
          {list.restarted ? (
            <p className={cx(s.quiet, s.pad)} role="status">
              {w.access.listChanged}
            </p>
          ) : null}
          {list.loading ? (
            <p className={cx(s.quiet, s.pad)} role="status">
              <i className={c.spin} aria-hidden="true" />
              {w.access.loading}
            </p>
          ) : list.error ? (
            <p className={cx(x.note, s.padNote)} role="alert">
              <Icon icon={TriangleAlert} size={15} />
              <span>{w.access.error}</span>
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={list.refetch}
              >
                {w.access.retry}
              </button>
            </p>
          ) : list.items.length === 0 && summary.total > 0 ? (
            <p className={cx(s.quiet, s.pad)} data-home-groups-empty={showing}>
              {showing === 'attention'
                ? w.show.noneWaiting
                : showing === 'local'
                  ? w.show.noneLocal
                  : w.summary.none}
            </p>
          ) : (
            <ul className={s.rows} data-home-groups-list={showing}>
              {list.items.map((row) => (
                <GroupItem
                  key={row.group}
                  card={card}
                  row={row}
                  open={open}
                  setOpen={setOpen}
                  flowHere={flowAt === row.group}
                />
              ))}
            </ul>
          )}
          {list.hasMore ? (
            <div className={g.more}>
              <button
                type="button"
                className={cx(styles.btn, styles.small)}
                onClick={list.more}
                disabled={list.readingMore}
                aria-busy={list.readingMore || undefined}
                data-home-groups-more=""
              >
                {list.readingMore ? <i className={c.spin} aria-hidden="true" /> : null}
                {w.show.more}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** Where a change in progress is drawn: the form for a new group, or under the group it is about. */
function flowPlace(state: HomeGroupChangeState): string | 'create' | null {
  switch (state.status) {
    case 'previewing':
    case 'refused':
    case 'failed':
      return state.change.kind === 'create' ? 'create' : state.change.group;
    case 'preview':
    case 'confirming':
    case 'lost':
      return state.held.change.kind === 'create' ? 'create' : state.held.change.group;
    default:
      return null;
  }
}

/** The last change's outcome, in a polite live region that stays put under the card's head. */
function Outcome({ change, w, o }: { change: Change; w: HomeGroupsWords; o: HomeViewOptions }) {
  const st = change.state;
  return (
    <div className={s.outcome} role="status" aria-live="polite" data-home-groups-outcome="">
      {st.status === 'saved' ? (
        <div className={cx(s.bar, g.bar)}>
          <Icon icon={Check} size={16} />
          <span className={s.barText} data-home-groups-saved={st.saved.change}>
            {homeGroupSavedText(st.saved, st.name, o)}
          </span>
          <button
            type="button"
            className={cx(s.close, g.x)}
            aria-label={w.saved.dismiss}
            onClick={change.reset}
          >
            <Icon icon={X} size={16} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* One group ------------------------------------------------------------------------------------------------------ */

function GroupItem({
  card,
  row,
  open,
  setOpen,
  flowHere,
}: {
  card: Card;
  row: GroupRow;
  open: Open;
  setOpen: (o: Open) => void;
  flowHere: boolean;
}) {
  const { w, o, rooms, change } = card;
  const v = homeGroupRowView(row, { ...o, rooms });
  const detailOpen = (open?.kind === 'detail' || open?.kind === 'edit') && open.group === row.group;
  const editing = open?.kind === 'edit' && open.group === row.group;
  const openBack = useFocusBack<HTMLButtonElement>(detailOpen);
  const panel = `home-group-${row.group}`;
  const toggle = () => {
    if (detailOpen) {
      if (flowHere) change.reset();
      setOpen(null);
    } else setOpen({ kind: 'detail', group: row.group });
  };
  return (
    <li
      className={cx(s.row, g.row)}
      data-home-group={row.group}
      data-source={row.source}
      data-review={row.review}
    >
      <div className={s.rowMain}>
        <span className={cx(styles.ic, s.rowIc)} aria-hidden="true">
          <Icon icon={SOURCE_ICONS[row.source]} size={17} />
        </span>
        <div className={styles.tx}>
          <b>{v.name}</b>
          <small>{[v.sourceText, v.modeText, v.room].filter((p): p is string => !!p).join(' · ')}</small>
        </div>
        <span className={cx(styles.chip, TONE_CHIP[v.tone], g.state)} data-home-group-review={row.review}>
          {v.reviewText}
        </span>
      </div>
      <div className={g.facts}>
        {v.changes ? <p className={g.changes}>{v.changes}</p> : null}
        <p>{v.writes}</p>
        {v.pending ? (
          <p className={g.pending} data-home-group-pending="">
            <Icon icon={ShieldCheck} size={14} />
            <span>{v.pending}</span>
          </p>
        ) : null}
        <p className={g.reads}>{v.reads}</p>
        <p className={g.muted}>
          {v.rules} · {v.reviewed}
        </p>
      </div>
      <div className={s.rowActs}>
        <button
          ref={openBack}
          type="button"
          className={cx(styles.btn, styles.small)}
          aria-expanded={detailOpen}
          aria-controls={detailOpen ? panel : undefined}
          aria-label={fillWords(detailOpen ? w.closeLabel : w.openLabel, { name: row.name })}
          onClick={toggle}
          data-home-group-open={row.group}
        >
          <Icon icon={ChevronDown} size={15} className={cx(g.chev, detailOpen && g.chevOpen)} />
          {detailOpen ? w.close : w.open}
        </button>
      </div>
      {detailOpen ? (
        <div id={panel} className={g.detailWrap}>
          <GroupDetail card={card} row={row} editing={editing} setOpen={setOpen} flowHere={flowHere} />
        </div>
      ) : null}
    </li>
  );
}

function GroupDetail({
  card,
  row,
  editing,
  setOpen,
  flowHere,
}: {
  card: Card;
  row: GroupRow;
  editing: boolean;
  setOpen: (o: Open) => void;
  flowHere: boolean;
}) {
  const { app, w, o, rooms, change, choose } = card;
  const q = useHomeGroup(app, row.group);
  const [wantMore, setWantMore] = useState(false);
  const pages = useHomeGroupMembers(app, row.group, q.data?.revision ?? null, wantMore);
  const detail = q.data;
  const view = useMemo(
    () => (detail ? homeGroupDetailView(detail, { ...o, rooms, morePages: pages.items }) : null),
    [detail, o, rooms, pages.items],
  );
  const editBack = useFocusBack<HTMLButtonElement>(editing);
  // The button that started a preview here gets the keyboard back when the preview closes, while it is still there.
  const opener = useRef<HTMLElement | null>(null);
  const wasFlow = useRef(flowHere);
  useEffect(() => {
    if (wasFlow.current && !flowHere && opener.current?.isConnected) opener.current.focus();
    wasFlow.current = flowHere;
  }, [flowHere]);
  if (q.isPending)
    return (
      <p className={s.quiet} role="status">
        <i className={c.spin} aria-hidden="true" />
        {w.detail.loading}
      </p>
    );
  if (!detail || !view)
    return (
      <p className={cx(x.note, g.noteTight)} role="alert">
        <Icon icon={TriangleAlert} size={15} />
        <span>{w.detail.error}</span>
        <button
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost)}
          onClick={() => void q.refetch()}
        >
          {w.access.retry}
        </button>
      </p>
    );
  const group = detail.group;
  const revision = Math.max(card.revision, detail.revision);
  const busy = change.busy;
  const start = (made: ReturnType<typeof homeGroupApproveChange>) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void change.preview(made, revision, group.name);
  };
  const approve = () => start(homeGroupApproveChange(group));
  const remove = () => start(homeGroupRemoveChange(group));
  const local = group.source === 'local';
  const members = detail.members.flatMap((m) => (m.value ? [m.value] : []));
  return (
    <div className={g.detail} data-home-group-detail={group.group}>
      {flowHere ? (
        <PreviewPanel
          card={{ ...card, revision }}
          onBack={() => change.reset()}
          onClose={() => change.reset()}
          {...(editing ? { onEdit: () => change.reset() } : {})}
        />
      ) : editing ? (
        <GroupForm
          card={{ ...card, revision }}
          editing={{ row: group, members, named: detail.members }}
          onClose={() => setOpen({ kind: 'detail', group: group.group })}
        />
      ) : null}
      <div className={g.section}>
        <h4 className={g.h}>{w.detail.members}</h4>
        <ul className={g.members}>
          {view.members.map((m) => (
            <MemberItem key={m.key} m={m} />
          ))}
        </ul>
        {view.membersMore ? (
          <p className={g.more}>
            <span className={g.muted}>{view.membersMore}</span>
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              onClick={() => (wantMore ? pages.more() : setWantMore(true))}
              disabled={pages.readingMore || pages.loading}
              data-home-group-more-members=""
            >
              {w.detail.readMore}
            </button>
          </p>
        ) : null}
      </div>
      <div className={g.section}>
        <h4 className={g.h}>{w.detail.effects}</h4>
        {view.noEffects ? (
          <p className={g.muted}>{view.noEffects}</p>
        ) : (
          <ul className={g.effects}>
            {view.effects.map((ef) => (
              <li key={ef.action} data-home-group-effect={ef.action}>
                <b>{ef.label}</b>
                <span>{ef.line}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {card.actions ? (
        <GroupActions here={card.actions} detail={detail} revision={revision} blocked={flowHere || busy} />
      ) : null}
      <div className={g.section}>
        <h4 className={g.h}>{w.detail.rules}</h4>
        {view.rules.length === 0 && !view.rulesMore ? (
          <p className={g.muted}>{w.rules.none}</p>
        ) : (
          <ul className={g.rules}>
            {view.rules.map((rv) => (
              <li key={rv.rule} data-home-group-rule={rv.rule} data-state={rv.state}>
                <span className={g.ruleText}>
                  <b>{rv.name}</b>
                  <small>{rv.uses}</small>
                </span>
                <span className={cx(styles.chip, TONE_CHIP[rv.tone])}>{rv.stateText}</span>
                <Link
                  to={homeRulePath(card.base, rv.rule) as never}
                  className={cx(styles.btn, styles.small, styles.ghost)}
                  aria-label={fillWords(w.detail.openRuleLabel, { name: rv.name })}
                >
                  {w.detail.openRule}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {view.rulesMore ? <p className={g.muted}>{view.rulesMore}</p> : null}
      </div>
      {view.next.length > 0 || (local && choose) ? (
        <div className={g.section}>
          <h4 className={g.h}>{w.detail.next}</h4>
          <div className={s.acts}>
            {view.next.map((n) => (
              <NextStep
                key={n.action}
                n={n}
                card={card}
                onApprove={approve}
                disabled={!choose || busy || flowHere}
              />
            ))}
            {local && choose ? (
              <>
                <button
                  ref={editBack}
                  type="button"
                  className={cx(styles.btn, styles.small)}
                  onClick={() => {
                    change.reset();
                    setOpen({ kind: 'edit', group: group.group });
                  }}
                  disabled={busy || editing}
                  aria-label={fillWords(w.act.editLabel, { name: group.name })}
                  data-home-group-edit={group.group}
                >
                  <Icon icon={Pencil} size={15} />
                  {w.act.edit}
                </button>
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.ghost, s.danger)}
                  onClick={remove}
                  disabled={busy || flowHere}
                  aria-label={fillWords(w.act.removeLabel, { name: group.name })}
                  data-home-group-remove={group.group}
                >
                  <Icon icon={Trash2} size={15} />
                  {w.act.remove}
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MemberItem({ m }: { m: HomeGroupMemberView }) {
  return (
    <li className={g.member} data-home-group-member={m.value ?? m.name} data-write={m.write}>
      <span className={g.memberText}>
        <b>{m.name}</b>
        <small>{[m.kind, m.room, ...m.notes].join(' · ')}</small>
        {m.problem ? <small className={g.problem}>{m.problem}</small> : null}
      </span>
      <span className={g.memberTags}>
        {m.change ? (
          <span
            className={cx(styles.chip, styles.chipPlain, m.changeKind !== 'kept' && g.changed)}
            data-change={m.changeKind}
          >
            {m.change}
          </span>
        ) : null}
        <span className={cx(styles.chip, TONE_CHIP[m.tone])}>{m.writeText}</span>
      </span>
    </li>
  );
}

function NextStep({
  n,
  card,
  onApprove,
  disabled,
}: {
  n: HomeGroupNextView;
  card: Card;
  onApprove: () => void;
  disabled: boolean;
}) {
  const cls = cx(styles.btn, styles.small);
  switch (n.kind) {
    case 'approve':
      return (
        <button
          type="button"
          className={cx(cls, x.pri)}
          onClick={onApprove}
          disabled={disabled}
          data-home-group-approve=""
        >
          <Icon icon={ShieldCheck} size={15} />
          {n.label}
        </button>
      );
    case 'rule':
      return (
        <Link to={homeRulePath(card.base, n.rule) as never} className={cls} data-home-group-next={n.action}>
          {n.label}
        </Link>
      );
    case 'device':
      return (
        <Link
          to={`${card.base}/devices/${encodeURIComponent(n.device)}` as never}
          className={cls}
          title={n.line}
          data-home-group-next={n.action}
        >
          {n.label}
        </Link>
      );
    case 'bring_in':
      return (
        <Link
          to={`${card.base}/migrate` as never}
          search={{ step: 'bring_in' } as never}
          className={cls}
          data-home-group-next={n.action}
        >
          {n.label}
        </Link>
      );
    case 'add_device':
      return (
        <Link to={`${card.base}/connectors` as never} className={cls} data-home-group-next={n.action}>
          {n.label}
        </Link>
      );
    default:
      return <span className={g.muted}>{n.label}</span>;
  }
}

/* Making and changing a local group ------------------------------------------------------------------------------- */

function GroupForm({
  card,
  editing,
  onClose,
}: {
  card: Card;
  editing: { row: GroupRow; members: readonly string[]; named: readonly GroupMember[] } | null;
  onClose: () => void;
}) {
  const { w, o, change, candidates, roomList, revision } = card;
  const id = useId();
  const f = w.form;
  const [draft, setDraft] = useState<HomeGroupDraft>(() =>
    editing ? homeGroupDraft({ row: editing.row, members: editing.members }) : homeGroupDraft(),
  );
  const [wordTouched, setWordTouched] = useState(!!editing);
  const [problems, setProblems] = useState<HomeGroupDraftProblem[]>([]);
  const [find, setFind] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const set = (patch: Partial<HomeGroupDraft>) => {
    setDraft((d) => {
      const next = { ...d, ...patch };
      if (patch.name !== undefined && !wordTouched) next.word = homeGroupHelperWord(patch.name);
      return next;
    });
    setProblems([]);
  };
  // Members already in the group that the choices don't offer now (a device that stopped being writable) stay
  // listed, ticked, so the owner can take them out.
  const extra = useMemo(() => {
    const known = new Set(candidates.map((cand) => cand.value));
    return (editing?.named ?? []).flatMap((m) =>
      m.value && !known.has(m.value) ? [{ value: m.value, name: m.name }] : [],
    );
  }, [candidates, editing]);
  const found = useMemo(() => homeGroupCandidatesFound(candidates, find), [candidates, find]);
  const byRoom = useMemo(() => {
    const out = new Map<string, HomeGroupCandidate[]>();
    for (const cand of found) out.set(cand.roomName, [...(out.get(cand.roomName) ?? []), cand]);
    return [...out.entries()];
  }, [found]);
  const chosen = new Set(draft.members);
  const toggle = (value: string) =>
    set({
      members: chosen.has(value) ? draft.members.filter((v) => v !== value) : [...draft.members, value],
    });
  const readings: { value: HomeGroupDraft['reading']; label: string }[] = [
    ...(editing ? [{ value: 'keep' as const, label: f.readingKeep }] : []),
    { value: 'none', label: f.readingNone },
    { value: 'any_on', label: f.readingAny },
    { value: 'all_on', label: f.readingAll },
  ];
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const made = editing
      ? homeGroupEditChange(editing.row, editing.members, draft)
      : homeGroupCreateChange(draft);
    if (!made.ok) {
      setProblems(made.problems);
      return;
    }
    void change.preview(made.change, revision, draft.name.trim());
  };
  const problem = (p: HomeGroupDraftProblem) =>
    problems.includes(p) ? (
      <p className={e.problem} id={`${id}-${p}`} role="alert" data-home-group-problem={p}>
        {homeGroupDraftProblemText(p, o)}
      </p>
    ) : null;
  const busy = change.busy;
  const title = editing ? fillWords(f.editTitle, { name: editing.row.name }) : f.createTitle;
  return (
    <form
      className={s.form}
      onSubmit={submit}
      noValidate
      aria-labelledby={`${id}-title`}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !busy) {
          ev.stopPropagation();
          onClose();
        }
      }}
      data-home-group-form={editing ? 'edit' : 'create'}
    >
      <h4 id={`${id}-title`} ref={heading} tabIndex={-1} className={s.formTitle}>
        {title}
      </h4>
      <p className={s.formKind}>{f.lead}</p>
      <div className={s.formRow}>
        <div className={cx(s.field, g.grow)}>
          <label className={e.word} htmlFor={`${id}-name`}>
            {f.name}
          </label>
          <input
            id={`${id}-name`}
            className={e.input}
            type="text"
            value={draft.name}
            maxLength={80}
            autoComplete="off"
            disabled={busy}
            aria-invalid={problems.includes('name') || undefined}
            aria-describedby={problems.includes('name') ? `${id}-name` : undefined}
            onChange={(ev) => set({ name: ev.target.value })}
            data-home-group-name=""
          />
          {problem('name')}
        </div>
        <div className={s.field}>
          <label className={e.word} htmlFor={`${id}-room`}>
            {f.room}
          </label>
          <select
            id={`${id}-room`}
            className={e.select}
            value={draft.room ?? ''}
            disabled={busy}
            onChange={(ev) => set({ room: ev.target.value || null })}
            data-home-group-room=""
          >
            <option value="">{f.noRoom}</option>
            {roomList.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className={s.group} aria-describedby={`${id}-chosen`}>
        <legend className={e.word}>{f.members}</legend>
        <div className={g.pickHead}>
          <input
            className={cx(e.input, g.find)}
            type="search"
            value={find}
            placeholder={f.find}
            aria-label={f.find}
            onChange={(ev) => setFind(ev.target.value)}
            data-home-group-find=""
          />
          <span id={`${id}-chosen`} className={g.muted} aria-live="polite">
            {fillWords(f.chosen, { count: String(chosen.size), max: String(LOCAL_GROUP_MEMBERS_MAX) })}
          </span>
        </div>
        {candidates.length === 0 && extra.length === 0 ? (
          <p className={g.muted}>{f.noCandidates}</p>
        ) : found.length === 0 && find.trim() ? (
          <p className={g.muted}>{fillWords(f.noneFound, { find: find.trim() })}</p>
        ) : null}
        <div className={g.pick} data-home-group-pick="">
          {extra.length > 0 ? (
            <div className={g.pickRoom}>
              <span className={g.pickRoomName}>{f.notWritable}</span>
              {extra.map((m) => (
                <label key={m.value} className={cx(e.check, g.pickItem)}>
                  <input
                    type="checkbox"
                    checked={chosen.has(m.value)}
                    disabled={busy}
                    onChange={() => toggle(m.value)}
                    data-home-group-member-pick={m.value}
                  />
                  {m.name}
                </label>
              ))}
            </div>
          ) : null}
          {byRoom.map(([room, list]) => (
            <div key={room} className={g.pickRoom}>
              <span className={g.pickRoomName}>{room}</span>
              {list.map((cand) => (
                <label key={cand.value} className={cx(e.check, g.pickItem)}>
                  <input
                    type="checkbox"
                    checked={chosen.has(cand.value)}
                    disabled={busy || (!chosen.has(cand.value) && chosen.size >= LOCAL_GROUP_MEMBERS_MAX)}
                    onChange={() => toggle(cand.value)}
                    data-home-group-member-pick={cand.value}
                  />
                  {cand.name}
                </label>
              ))}
            </div>
          ))}
        </div>
        {problem('members')}
      </fieldset>
      <fieldset className={s.group}>
        <legend className={e.word}>{f.reading}</legend>
        <div className={g.readings}>
          {readings.map((r) => (
            <label key={r.value} className={cx(e.check, g.reading)}>
              <input
                type="radio"
                name={`${id}-reading`}
                value={r.value}
                checked={draft.reading === r.value}
                disabled={busy}
                onChange={() => set({ reading: r.value })}
                data-home-group-reading={r.value}
              />
              {r.label}
            </label>
          ))}
        </div>
        <p className={e.hint}>{fillWords(f.readingHint, { max: String(HOME_GROUP_READING_MAX) })}</p>
        {problem('reading')}
        {draft.reading === 'any_on' || draft.reading === 'all_on' ? (
          <div className={s.field}>
            <label className={e.word} htmlFor={`${id}-word`}>
              {f.helperWord}
            </label>
            <input
              id={`${id}-word`}
              className={cx(e.input, styles.mono)}
              type="text"
              value={draft.word}
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              aria-invalid={problems.includes('word') || undefined}
              onChange={(ev) => {
                setWordTouched(true);
                set({ word: ev.target.value.toLowerCase() });
              }}
              data-home-group-word=""
            />
            {draft.word ? <p className={e.hint}>{fillWords(f.helperHint, { word: draft.word })}</p> : null}
            {problem('word')}
          </div>
        ) : null}
      </fieldset>
      {problem('nothing')}
      <div className={s.acts}>
        <button
          type="submit"
          className={cx(styles.btn, x.pri)}
          disabled={busy}
          aria-busy={busy || undefined}
          data-home-group-preview=""
        >
          {busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {f.preview}
        </button>
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onClose} disabled={busy}>
          {f.cancel}
        </button>
      </div>
    </form>
  );
}

/* The preview, and confirming it -------------------------------------------------------------------------------- */

function PreviewPanel({
  card,
  onBack,
  onClose,
  onEdit,
}: {
  card: Card;
  /** Back to the form, or out of the flow. */
  onBack: () => void;
  onClose: () => void;
  onEdit?: () => void;
}) {
  const { w, o, rooms, change, choose } = card;
  const st = change.state;
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const status = st.status;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the heading takes the keyboard each time the flow moves on
  useEffect(() => {
    heading.current?.focus();
  }, [status]);
  const pw = w.preview;
  let body: ReactNode = null;
  let title = '';
  const close = (
    <button
      type="button"
      className={cx(s.close, g.x)}
      aria-label={w.close}
      onClick={onClose}
      disabled={change.busy}
      data-home-group-flow-close=""
    >
      <Icon icon={X} size={18} />
    </button>
  );
  if (st.status === 'previewing') {
    title = fillWords(pw.title[st.change.kind], { name: st.name });
    body = (
      <p className={s.quiet} role="status">
        <i className={c.spin} aria-hidden="true" />
        {pw.working}
      </p>
    );
  } else if (st.status === 'preview' || st.status === 'confirming' || st.status === 'lost') {
    const held = st.held;
    const v = homeGroupPreviewView(held.preview, held.name, { ...o, rooms });
    title = v.title;
    const expired = st.status !== 'confirming' && st.expired;
    const canConfirm = st.status === 'preview' && !expired && v.holdsUp && choose;
    const again = () => void change.preview(held.change, card.revision, held.name);
    body = (
      <>
        <p className={s.formKind}>{v.lead}</p>
        <div className={g.section}>
          <h5 className={g.h}>{pw.members}</h5>
          <ul className={g.members}>
            {v.members.map((m) => (
              <li
                key={m.value}
                className={cx(g.member, (m.gains || m.loses) && g.memberChanged)}
                data-home-group-preview-member={m.value}
                data-gains={m.gains || undefined}
                data-loses={m.loses || undefined}
              >
                <span className={g.memberText}>
                  <b>{m.name}</b>
                  <small>{[m.room, m.change].filter((p): p is string => !!p).join(' · ')}</small>
                </span>
                <span className={g.beforeAfter}>
                  <small>{m.before}</small>
                  <small className={cx(m.gains && g.gain, m.loses && g.lose)}>{m.after}</small>
                </span>
              </li>
            ))}
          </ul>
          {v.membersMore ? <p className={g.muted}>{v.membersMore}</p> : null}
        </div>
        <div className={g.section} data-home-group-preview-writes="">
          {v.writes.map((line) => (
            <p key={line} className={g.line}>
              {line}
            </p>
          ))}
          <p className={g.line}>{v.helper}</p>
        </div>
        <div className={g.section}>
          <h5 className={g.h}>{pw.rules}</h5>
          {v.noRules ? <p className={g.muted}>{v.noRules}</p> : null}
          <ul className={g.rules}>
            {v.rules.map((r) => (
              <li key={r.rule} data-home-group-preview-rule={r.rule} data-effect={r.effect}>
                <span className={g.ruleText}>
                  <b>{r.name}</b>
                  <small>{r.text}</small>
                </span>
              </li>
            ))}
          </ul>
          {v.rulesMore ? <p className={g.muted}>{v.rulesMore}</p> : null}
        </div>
        {v.nothingBroadens ? (
          <p className={cx(x.note, g.noteTight)} data-home-group-nothing-broadens="">
            <Icon icon={ShieldCheck} size={15} />
            <span>{v.nothingBroadens}</span>
          </p>
        ) : null}
        {st.status === 'lost' ? (
          <p className={cx(x.note, g.noteTight)} role="alert" data-home-group-lost={expired ? 'expired' : ''}>
            <Icon icon={TriangleAlert} size={15} />
            <span>{expired ? w.lostExpired : w.lost}</span>
          </p>
        ) : (
          <p className={cx(g.muted, expired && g.expired)} data-home-group-holds={expired ? 'expired' : ''}>
            {expired ? pw.expired : v.holds}
          </p>
        )}
        <div className={s.acts}>
          {st.status === 'lost' ? (
            expired ? (
              <button
                type="button"
                className={cx(styles.btn, x.pri)}
                onClick={onClose}
                data-home-group-read-again=""
              >
                {w.access.readAgain}
              </button>
            ) : (
              <button
                type="button"
                className={cx(styles.btn, x.pri)}
                onClick={() => void change.retry()}
                disabled={change.busy || !choose}
                data-home-group-retry=""
              >
                {w.retry}
              </button>
            )
          ) : expired ? (
            <button
              type="button"
              className={cx(styles.btn, x.pri)}
              onClick={again}
              disabled={change.busy || !choose}
              data-home-group-again=""
            >
              {pw.again}
            </button>
          ) : (
            <button
              type="button"
              className={cx(styles.btn, x.pri, held.change.kind === 'remove' && s.danger)}
              onClick={() => void change.confirm()}
              disabled={!canConfirm || change.busy}
              aria-busy={st.status === 'confirming' || undefined}
              data-home-group-confirm={held.change.kind}
            >
              {st.status === 'confirming' ? <i className={c.spin} aria-hidden="true" /> : null}
              {st.status === 'confirming' ? pw.confirming : v.confirm}
            </button>
          )}
          {st.status !== 'lost' ? (
            <button
              type="button"
              className={cx(styles.btn, styles.ghost)}
              onClick={held.change.kind === 'edit' && onEdit ? onEdit : onBack}
              disabled={change.busy}
              data-home-group-back=""
            >
              {pw.back}
            </button>
          ) : null}
        </div>
      </>
    );
  } else if (st.status === 'refused' || st.status === 'failed') {
    title = fillWords(pw.title[st.change.kind], { name: st.name });
    const text = st.status === 'refused' ? homeGroupsRefusalText(st.why, o) : w.failed;
    const again = () => void change.preview(st.change, card.revision, st.name);
    body = (
      <>
        <p
          className={cx(x.note, g.noteTight)}
          role="alert"
          data-home-group-refused={st.status === 'refused' ? st.why : 'failed'}
        >
          <Icon icon={TriangleAlert} size={15} />
          <span>{text}</span>
        </p>
        <div className={s.acts}>
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            onClick={again}
            disabled={change.busy || !choose}
            data-home-group-again=""
          >
            {pw.again}
          </button>
          <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onBack}>
            {pw.back}
          </button>
        </div>
      </>
    );
  } else return null;
  return (
    <section
      className={cx(s.form, g.preview)}
      aria-labelledby={`${id}-title`}
      aria-busy={change.busy || undefined}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !change.busy) {
          ev.stopPropagation();
          onClose();
        }
      }}
      data-home-group-flow={st.status}
    >
      <div className={g.previewHead}>
        <h4 id={`${id}-title`} ref={heading} tabIndex={-1} className={s.formTitle}>
          {title}
        </h4>
        {close}
      </div>
      {body}
    </section>
  );
}
