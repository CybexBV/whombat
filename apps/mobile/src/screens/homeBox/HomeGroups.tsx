/**
 * Groups on the phone's Automations tab (Home API 2.26, `groups`): every group Home reads or writes through, Home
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
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import Boxes from 'lucide-react-native/icons/boxes';
import Sigma from 'lucide-react-native/icons/sigma';
import UserRound from 'lucide-react-native/icons/user-round';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { Circle, CircleDot, DoorOpen, type LucideIcon, Plus } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button, Chip } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { GroupActions, type GroupActionsHere } from './HomeGroupActions';
import { Tick, useSpoken } from './HomeWorkshopParts';
import { HomeCard, HomeCardHead, HomeIconTile, HomeSmallButton } from './parts';
import { HomeRuleNote } from './rules';
import { useHomeEditorChoices, useHomeRulesHere } from './rulesHere';

type OpenSession = Extract<HomeConnectionState, { phase: 'open' }>;
type Change = ReturnType<typeof useHomeGroupChange>;

const SOURCE_ICONS: Record<GroupRow['source'], LucideIcon> = {
  group: Boxes,
  aggregate: Sigma,
  area: DoorOpen,
  local: UserRound,
};

/** Where a next step leads on the phone; a step with nowhere to go here is only said. */
export interface HomeGroupsOpen {
  onOpenRule?: (rule: string) => void;
  onOpenDevice?: (device: string) => void;
  onBringIn?: () => void;
  /** Opens a new automation, which starts with the steps a group handed it (2.29). */
  onStartRule?: () => void;
}

/**
 * The groups card for the Home box the Automations tab is about; nothing for anyone but the owner, through a Whombat,
 * or on a Home box below 2.26. Mount it on the tab.
 */
export function HomeGroups({ timeZone, ...open }: { timeZone?: string | undefined } & HomeGroupsOpen) {
  const scope = useHomeBoxScope();
  const rules = useHomeRulesHere();
  const { rawLocale } = useI18n();
  // Remembered while the session is away, so the owner still reads what Home said during a short drop.
  const last = useRef<(Pick<OpenSession, 'api' | 'route'> & { box: string; person: string }) | null>(null);
  if (last.current?.box !== scope?.box) last.current = null;
  const you = scope?.state.phase === 'open' ? (scope.state.you as { person?: string } | null) : null;
  if (scope?.state.phase === 'open' && you?.person)
    last.current = { box: scope.box, api: scope.state.api, route: scope.state.route, person: you.person };
  if (!scope || !rules || !last.current) return null;
  if (!homeGroupsShown({ api: last.current.api, role: rules.role, route: last.current.route })) return null;
  return (
    <GroupsWithChoices
      key={`${scope.box}:${last.current.person}`}
      app={rules.app}
      box={scope.box}
      person={last.current.person}
      version={last.current.api}
      route={last.current.route}
      connected={scope.state.phase === 'open'}
      locale={rawLocale}
      {...(timeZone ? { timeZone } : {})}
      {...open}
    />
  );
}

/** The outputs the owner may put in a group, and the rooms' names, from what the automation editors pick from. */
function GroupsWithChoices(props: Omit<Parameters<typeof HomeGroupsPanel>[0], 'candidates' | 'rooms'>) {
  const rules = useHomeRulesHere();
  const choices = useHomeEditorChoices(rules);
  const o = useMemo(() => ({ locale: props.locale }), [props.locale]);
  const candidates = useMemo(() => homeGroupCandidates(choices, o), [choices, o]);
  const rooms = useMemo(
    () => (choices?.rooms ?? []).flatMap((r) => (r.id && r.name ? [{ id: r.id, name: r.name }] : [])),
    [choices],
  );
  // Every automation, for comparing one with a group: read only where the Home box has group actions.
  const actions = homeGroupActionsAccess(props.version, {
    role: rules?.role,
    route: props.route,
    connected: true,
  });
  const all = useHomeRules(rules?.app ?? null, { enabled: actions.view === 'shown' });
  return (
    <HomeGroupsPanel {...props} candidates={candidates} rooms={rooms} rules={all.data?.rules ?? NO_RULES} />
  );
}

const NO_RULES: readonly HomeGroupDriftRule[] = [];

interface Card {
  app: HomeAppApi;
  o: HomeViewOptions;
  w: HomeGroupsWords;
  rooms: HomeGroupRooms;
  roomList: readonly { id: string; name: string }[];
  candidates: readonly HomeGroupCandidate[];
  choose: boolean;
  revision: number;
  change: Change;
  open: HomeGroupsOpen;
  /** A group's commands (2.29); null below it, or where the owner may not use them. */
  actions: GroupActionsHere | null;
}

type Open = { kind: 'detail'; group: string } | { kind: 'create' } | { kind: 'edit'; group: string } | null;

/** The card for one Home box and one owner; mount it keyed by both. */
export function HomeGroupsPanel({
  app,
  box,
  person,
  version,
  route,
  connected,
  locale,
  timeZone,
  candidates,
  rooms: roomList,
  rules = NO_RULES,
  ...open
}: {
  app: HomeAppApi;
  box: string;
  person: string;
  version: OpenSession['api'] | null;
  route: OpenSession['route'];
  connected: boolean;
  locale: string;
  timeZone?: string;
  candidates: readonly HomeGroupCandidate[];
  rooms: readonly { id: string; name: string }[];
  /** Every automation, for comparing one with a group (2.29). */
  rules?: readonly HomeGroupDriftRule[];
} & HomeGroupsOpen) {
  const theme = useTheme();
  const o = useMemo<HomeViewOptions>(
    () => ({ locale, ...(timeZone ? { timeZone } : {}) }),
    [locale, timeZone],
  );
  const w = useMemo(() => homeGroupsWords(locale), [locale]);
  const groups = useHomeGroups(app, { version, role: 'owner', route, connected });
  const change = useHomeGroupChange(app, { box, person });
  const command = useHomeGroupAction(app, { box, person });
  const steps = useHomeGroupExpansion(app, { box, person });
  const rooms = useMemo(() => new Map(roomList.map((r) => [r.id, r.name])), [roomList]);
  const names = useMemo(() => new Map(candidates.map((cand) => [cand.value, cand.name])), [candidates]);
  const actionsAccess = homeGroupActionsAccess(version, { role: 'owner', route, connected });
  const access = groups.access;
  const shown = access.view === 'groups';
  const now = { ...o, now: new Date(groups.now) };
  const summary = shown ? homeGroupsSummaryView(access.summary, now) : null;
  const [show, setShow] = useState<HomeGroupsShow | null>(null);
  const showing: HomeGroupsShow = show ?? (summary && summary.waiting > 0 ? 'attention' : 'all');
  const list = useHomeGroupsList(app, showing, shown ? access.summary.revision : null, shown);
  const [opened, setOpened] = useState<Open>(null);
  const choose = shown && access.choose;
  const st = change.state;
  const savedText = st.status === 'saved' ? homeGroupSavedText(st.saved, st.name, o) : null;
  useSpoken(savedText);
  // A confirmation that got no answer before the page closed is shown again where it was made, so Try again is there.
  const lostAt = st.status === 'lost' ? flowPlace(st) : null;
  useEffect(() => {
    if (lostAt === null) return;
    if (lostAt !== 'create') setShow((now) => now ?? 'all');
    setOpened((now) => now ?? (lostAt === 'create' ? { kind: 'create' } : { kind: 'detail', group: lostAt }));
  }, [lostAt]);
  // A command that got no answer before the page closed is shown again under its group, so Try again is there.
  const commandLostAt = command.state.status === 'lost' ? homeGroupActionPlace(command.state) : null;
  useEffect(() => {
    if (commandLostAt === null) return;
    setShow((now) => now ?? 'all');
    setOpened((now) => now ?? { kind: 'detail', group: commandLostAt });
  }, [commandLostAt]);
  const saved = st.status === 'saved' ? st : null;
  useEffect(() => {
    if (!saved) return;
    setOpened((now) =>
      now?.kind === 'create' || now?.kind === 'edit' || saved.change.kind === 'remove' ? null : now,
    );
  }, [saved]);
  if (access.view === 'older') return null;
  const unavailable = access.view === 'unavailable' ? homeGroupsUnavailableText(access.why, o) : null;
  if (access.view === 'unavailable' && unavailable === null) return null;
  const card: Card | null = shown
    ? {
        app,
        o: now,
        w,
        rooms,
        roomList,
        candidates,
        choose,
        revision: list.revision ?? access.summary.revision,
        change,
        open,
        actions:
          actionsAccess.view === 'shown'
            ? {
                app,
                o: now,
                rooms,
                access: actionsAccess,
                choose,
                command,
                steps,
                rules,
                names,
                ...(open.onStartRule && { onStartRule: open.onStartRule }),
                ...(open.onOpenRule && { onOpenRule: open.onOpenRule }),
              }
            : null,
      }
    : null;
  const flowAt = flowPlace(st);
  const readOnly = shown ? homeGroupsReadOnlyText(access, now) : null;
  return (
    <HomeCard>
      <HomeCardHead icon={Boxes} title={w.title} sub={w.sub} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }} testID="home-groups">
        {savedText ? (
          <View
            style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2 }}
            testID="home-groups-saved"
          >
            <Text weight={600} lh={1.45} accessibilityLiveRegion="polite">
              {savedText}
            </Text>
            <HomeSmallButton ghost label={w.saved.dismiss} onPress={change.reset} />
          </View>
        ) : null}
        {groups.loading ? (
          <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
            {w.access.loading}
          </Text>
        ) : groups.error && !shown ? (
          <>
            <HomeRuleNote text={w.access.error} />
            <Button wrap variant="secondary" label={w.access.retry} onPress={groups.readAgain} />
          </>
        ) : unavailable ? (
          <Text lh={1.45} color={theme.colors.ink2}>
            {unavailable}
          </Text>
        ) : null}
        {card && summary ? (
          <>
            <View style={{ gap: 8 }}>
              <Text size={13} color={theme.colors.mut}>
                {summary.checked}
              </Text>
              {summary.counts.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {summary.counts.map((n) => (
                    <Pill key={n.key} text={n.text} tone={n.warn ? 'warn' : 'plain'} />
                  ))}
                </View>
              ) : null}
              {summary.quiet ? (
                <Text lh={1.45} color={theme.colors.ink2}>
                  {summary.quiet}
                </Text>
              ) : null}
            </View>
            {readOnly ? (
              <>
                <HomeRuleNote text={readOnly} />
                {connected ? (
                  <Button
                    wrap
                    variant="secondary"
                    label={w.access.readAgain}
                    busy={groups.reading}
                    onPress={groups.readAgain}
                  />
                ) : null}
              </>
            ) : null}
            {summary.unreadable ? <HomeRuleNote text={summary.unreadable} /> : null}
            {opened?.kind === 'create' ? (
              flowAt === 'create' ? (
                <Preview
                  card={card}
                  onClose={() => {
                    change.reset();
                    setOpened(null);
                  }}
                />
              ) : (
                <GroupForm card={card} editing={null} onClose={() => setOpened(null)} />
              )
            ) : (
              <Button
                wrap
                variant="secondary"
                icon={Plus}
                label={w.newGroup}
                disabled={!choose || change.busy || !summary.roomForLocal}
                onPress={() => {
                  change.reset();
                  setOpened({ kind: 'create' });
                }}
              />
            )}
            {summary.total > 0 ? (
              <View
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
                accessibilityRole="tablist"
                accessibilityLabel={w.show.label}
              >
                {(['attention', 'all', 'local'] as const).map((k) => (
                  <Chip key={k} label={w.show[k]} active={showing === k} onPress={() => setShow(k)} />
                ))}
              </View>
            ) : null}
            {list.restarted ? (
              <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
                {w.access.listChanged}
              </Text>
            ) : null}
            {list.loading ? (
              <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
                {w.access.loading}
              </Text>
            ) : list.error ? (
              <>
                <HomeRuleNote text={w.access.error} />
                <Button wrap variant="secondary" label={w.access.retry} onPress={list.refetch} />
              </>
            ) : list.items.length === 0 && summary.total > 0 ? (
              <Text lh={1.45} color={theme.colors.ink2}>
                {showing === 'attention'
                  ? w.show.noneWaiting
                  : showing === 'local'
                    ? w.show.noneLocal
                    : w.summary.none}
              </Text>
            ) : (
              list.items.map((row, i) => (
                <GroupItem
                  key={row.group}
                  card={card}
                  row={row}
                  first={i === 0}
                  opened={opened}
                  setOpened={setOpened}
                  flowHere={flowAt === row.group}
                />
              ))
            )}
            {list.hasMore ? (
              <Button
                wrap
                variant="secondary"
                label={w.show.more}
                busy={list.readingMore}
                onPress={list.more}
              />
            ) : null}
          </>
        ) : null}
      </View>
    </HomeCard>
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

function Pill({ text, tone }: { text: string; tone: HomeGroupTone }) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  return (
    <View
      style={{
        minHeight: 24,
        paddingHorizontal: 10,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.colors.sf2,
        justifyContent: 'center',
      }}
    >
      <Text size={12.5} weight={600} color={color}>
        {text}
      </Text>
    </View>
  );
}

function Heading({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={12} weight={500} mono tracking={0.05} color={theme.colors.mut} accessibilityRole="header">
      {children.toUpperCase()}
    </Text>
  );
}

/* One group ------------------------------------------------------------------------------------------------------ */

function GroupItem({
  card,
  row,
  first,
  opened,
  setOpened,
  flowHere,
}: {
  card: Card;
  row: GroupRow;
  first: boolean;
  opened: Open;
  setOpened: (o: Open) => void;
  flowHere: boolean;
}) {
  const theme = useTheme();
  const { w, o, rooms, change } = card;
  const v = homeGroupRowView(row, { ...o, rooms });
  const isOpen = (opened?.kind === 'detail' || opened?.kind === 'edit') && opened.group === row.group;
  const toneColor =
    v.tone === 'ok' ? theme.colors.okText : v.tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
  return (
    <View
      testID={`home-group-${row.group}`}
      style={{
        gap: 8,
        paddingTop: first ? 4 : 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <HomeIconTile icon={SOURCE_ICONS[row.source]} size={34} warn={v.attention} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={15} weight={600}>
            {v.name}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {[v.sourceText, v.modeText, v.room].filter((p): p is string => !!p).join(' · ')}
          </Text>
        </View>
        <Text size={12.5} weight={600} color={toneColor} style={{ maxWidth: '40%', textAlign: 'right' }}>
          {v.reviewText}
        </Text>
      </View>
      <View style={{ gap: 3 }}>
        {v.changes ? (
          <Text size={13.5} weight={600}>
            {v.changes}
          </Text>
        ) : null}
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {v.writes}
        </Text>
        {v.pending ? (
          <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
            {v.pending}
          </Text>
        ) : null}
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {v.reads}
        </Text>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {`${v.rules} · ${v.reviewed}`}
        </Text>
      </View>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={fillWords(isOpen ? w.closeLabel : w.openLabel, { name: row.name })}
        accessibilityState={{ expanded: isOpen }}
        feedback="wash"
        ringRadius={10}
        onPress={() => {
          if (isOpen) {
            if (flowHere) change.reset();
            setOpened(null);
          } else setOpened({ kind: 'detail', group: row.group });
        }}
        style={{
          alignSelf: 'flex-start',
          minHeight: 44,
          paddingHorizontal: 14,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          justifyContent: 'center',
        }}
      >
        <Text size={13.5} weight={600}>
          {isOpen ? w.close : w.open}
        </Text>
      </Touchable>
      {isOpen ? (
        <GroupDetail
          card={card}
          row={row}
          editing={opened?.kind === 'edit'}
          setOpened={setOpened}
          flowHere={flowHere}
        />
      ) : null}
    </View>
  );
}

function GroupDetail({
  card,
  row,
  editing,
  setOpened,
  flowHere,
}: {
  card: Card;
  row: GroupRow;
  editing: boolean;
  setOpened: (o: Open) => void;
  flowHere: boolean;
}) {
  const theme = useTheme();
  const { app, w, o, rooms, change, choose } = card;
  const q = useHomeGroup(app, row.group);
  const [wantMore, setWantMore] = useState(false);
  const pages = useHomeGroupMembers(app, row.group, q.data?.revision ?? null, wantMore);
  const detail = q.data;
  if (q.isPending)
    return (
      <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
        {w.detail.loading}
      </Text>
    );
  if (!detail)
    return (
      <>
        <HomeRuleNote text={w.detail.error} />
        <Button wrap variant="secondary" label={w.access.retry} onPress={() => void q.refetch()} />
      </>
    );
  const view = homeGroupDetailView(detail, { ...o, rooms, morePages: pages.items });
  const group = detail.group;
  const revision = Math.max(card.revision, detail.revision);
  const here = { ...card, revision };
  const busy = change.busy;
  const local = group.source === 'local';
  const members = detail.members.flatMap((m) => (m.value ? [m.value] : []));
  return (
    <View
      style={{ gap: 14, padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2 }}
      testID={`home-group-detail-${group.group}`}
    >
      {flowHere ? (
        <Preview card={here} onClose={() => change.reset()} />
      ) : editing ? (
        <GroupForm
          card={here}
          editing={{ row: group, members, named: detail.members }}
          onClose={() => setOpened({ kind: 'detail', group: group.group })}
        />
      ) : null}
      <View style={{ gap: 6 }}>
        <Heading>{w.detail.members}</Heading>
        {view.members.map((m) => {
          const color =
            m.tone === 'ok'
              ? theme.colors.okText
              : m.tone === 'warn'
                ? theme.colors.warnText
                : theme.colors.mut;
          return (
            <View key={m.key} style={{ gap: 1, paddingVertical: 4 }} testID={`home-group-member-${m.key}`}>
              <Text size={14} weight={600}>
                {m.name}
              </Text>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {[m.kind, m.room, ...m.notes].join(' · ')}
              </Text>
              <Text size={12.5} weight={600} color={color}>
                {[m.change, m.writeText].filter((p): p is string => !!p).join(' · ')}
              </Text>
              {m.problem ? (
                <Text size={12.5} color={theme.colors.warnText}>
                  {m.problem}
                </Text>
              ) : null}
            </View>
          );
        })}
        {view.membersMore ? (
          <>
            <Text size={13} color={theme.colors.mut}>
              {view.membersMore}
            </Text>
            <HomeSmallButton
              label={w.detail.readMore}
              disabled={pages.readingMore || pages.loading}
              onPress={() => (wantMore ? pages.more() : setWantMore(true))}
            />
          </>
        ) : null}
      </View>
      <View style={{ gap: 6 }}>
        <Heading>{w.detail.effects}</Heading>
        {view.noEffects ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {view.noEffects}
          </Text>
        ) : (
          view.effects.map((e) => (
            <View key={e.action} style={{ gap: 1 }}>
              <Text size={14} weight={600}>
                {e.label}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.ink2}>
                {e.line}
              </Text>
            </View>
          ))
        )}
      </View>
      {card.actions ? (
        <GroupActions here={card.actions} detail={detail} revision={revision} blocked={flowHere || busy} />
      ) : null}
      <View style={{ gap: 6 }}>
        <Heading>{w.detail.rules}</Heading>
        {view.rules.length === 0 && !view.rulesMore ? (
          <Text size={13.5} color={theme.colors.ink2}>
            {w.rules.none}
          </Text>
        ) : (
          view.rules.map((r) => (
            <Touchable
              key={r.rule}
              accessibilityRole={card.open.onOpenRule ? 'link' : undefined}
              accessibilityLabel={`${r.name}, ${r.uses}, ${r.stateText}`}
              disabled={!card.open.onOpenRule}
              feedback="wash"
              ringRadius={10}
              onPress={() => card.open.onOpenRule?.(r.rule)}
              style={{ minHeight: 44, justifyContent: 'center', gap: 1 }}
            >
              <Text
                size={14}
                weight={600}
                color={card.open.onOpenRule ? theme.colors.brand : theme.colors.ink}
              >
                {r.name}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>{`${r.uses} · ${r.stateText}`}</Text>
            </Touchable>
          ))
        )}
        {view.rulesMore ? (
          <Text size={13} color={theme.colors.mut}>
            {view.rulesMore}
          </Text>
        ) : null}
      </View>
      {view.next.length > 0 || (local && choose) ? (
        <View style={{ gap: 8 }}>
          <Heading>{w.detail.next}</Heading>
          {view.next.map((n) => (
            <NextStep
              key={n.action}
              n={n}
              card={card}
              disabled={!choose || busy || flowHere}
              onApprove={() => void change.preview(homeGroupApproveChange(group), revision, group.name)}
            />
          ))}
          {local && choose ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <HomeSmallButton
                label={w.act.edit}
                accessibilityLabel={fillWords(w.act.editLabel, { name: group.name })}
                disabled={busy || editing}
                onPress={() => {
                  change.reset();
                  setOpened({ kind: 'edit', group: group.group });
                }}
              />
              <HomeSmallButton
                ghost
                label={w.act.remove}
                accessibilityLabel={fillWords(w.act.removeLabel, { name: group.name })}
                disabled={busy || flowHere}
                onPress={() => void change.preview(homeGroupRemoveChange(group), revision, group.name)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function NextStep({
  n,
  card,
  disabled,
  onApprove,
}: {
  n: HomeGroupNextView;
  card: Card;
  disabled: boolean;
  onApprove: () => void;
}) {
  const theme = useTheme();
  const go =
    n.kind === 'approve'
      ? onApprove
      : n.kind === 'rule' && card.open.onOpenRule
        ? () => card.open.onOpenRule?.(n.rule)
        : n.kind === 'device' && card.open.onOpenDevice
          ? () => card.open.onOpenDevice?.(n.device)
          : n.kind === 'bring_in' && card.open.onBringIn
            ? card.open.onBringIn
            : null;
  if (!go)
    return (
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {n.kind === 'device' ? n.line : n.label}
      </Text>
    );
  return (
    <Button
      wrap
      variant={n.kind === 'approve' ? 'primary' : 'secondary'}
      label={n.label}
      disabled={n.kind === 'approve' ? disabled : false}
      onPress={go}
    />
  );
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
  const theme = useTheme();
  const { w, o, change, candidates, roomList, revision } = card;
  const f = w.form;
  const [draft, setDraft] = useState<HomeGroupDraft>(() =>
    editing ? homeGroupDraft({ row: editing.row, members: editing.members }) : homeGroupDraft(),
  );
  const [wordTouched, setWordTouched] = useState(!!editing);
  const [problems, setProblems] = useState<HomeGroupDraftProblem[]>([]);
  const [find, setFind] = useState('');
  const set = (patch: Partial<HomeGroupDraft>) => {
    setDraft((d) => {
      const next = { ...d, ...patch };
      if (patch.name !== undefined && !wordTouched) next.word = homeGroupHelperWord(patch.name);
      return next;
    });
    setProblems([]);
  };
  const extra = useMemo(() => {
    const known = new Set(candidates.map((c) => c.value));
    return (editing?.named ?? []).flatMap((m) =>
      m.value && !known.has(m.value) ? [{ value: m.value, name: m.name }] : [],
    );
  }, [candidates, editing]);
  const found = useMemo(() => homeGroupCandidatesFound(candidates, find), [candidates, find]);
  const byRoom = useMemo(() => {
    const out = new Map<string, HomeGroupCandidate[]>();
    for (const c of found) out.set(c.roomName, [...(out.get(c.roomName) ?? []), c]);
    return [...out.entries()];
  }, [found]);
  const chosen = new Set(draft.members);
  const toggle = (value: string) =>
    set({
      members: chosen.has(value) ? draft.members.filter((v) => v !== value) : [...draft.members, value],
    });
  const problem = (p: HomeGroupDraftProblem) =>
    problems.includes(p) ? homeGroupDraftProblemText(p, o) : null;
  const busy = change.busy;
  const readings: { value: HomeGroupDraft['reading']; label: string }[] = [
    ...(editing ? [{ value: 'keep' as const, label: f.readingKeep }] : []),
    { value: 'none', label: f.readingNone },
    { value: 'any_on', label: f.readingAny },
    { value: 'all_on', label: f.readingAll },
  ];
  const roomName = draft.room ? (roomList.find((r) => r.id === draft.room)?.name ?? draft.room) : f.noRoom;
  const submit = () => {
    const made = editing
      ? homeGroupEditChange(editing.row, editing.members, draft)
      : homeGroupCreateChange(draft);
    if (!made.ok) return setProblems(made.problems);
    void change.preview(made.change, revision, draft.name.trim());
  };
  return (
    <View
      style={{
        gap: 14,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
      }}
      testID={`home-group-form-${editing ? 'edit' : 'create'}`}
    >
      <Text size={15} weight={600} accessibilityRole="header">
        {editing ? fillWords(f.editTitle, { name: editing.row.name }) : f.createTitle}
      </Text>
      <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
        {f.lead}
      </Text>
      <FormField
        label={f.name}
        value={draft.name}
        maxLength={80}
        editable={!busy}
        error={problem('name')}
        onChangeText={(name) => set({ name })}
      />
      <View style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2, overflow: 'hidden' }}>
        <PickerRow
          label={f.room}
          value={roomName}
          spoken={`${f.room}, ${roomName}`}
          enabled={!busy}
          last
          menu={{
            title: f.room,
            reactions: null,
            more: null,
            sections: [
              [
                { id: '', title: f.noRoom, checked: draft.room === null },
                ...roomList.map((r) => ({ id: r.id, title: r.name, checked: r.id === draft.room })),
              ],
            ],
          }}
          onPick={(id) => set({ room: id || null })}
        />
      </View>
      <View style={{ gap: 6 }}>
        <Heading>{f.members}</Heading>
        <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {fillWords(f.chosen, { count: String(chosen.size), max: String(LOCAL_GROUP_MEMBERS_MAX) })}
        </Text>
        <FormField label={f.find} value={find} onChangeText={setFind} autoCorrect={false} />
        {candidates.length === 0 && extra.length === 0 ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {f.noCandidates}
          </Text>
        ) : found.length === 0 && find.trim() ? (
          <Text size={13.5} color={theme.colors.ink2}>
            {fillWords(f.noneFound, { find: find.trim() })}
          </Text>
        ) : null}
        {extra.length > 0 ? (
          <View>
            <Text size={12.5} weight={600} color={theme.colors.mut}>
              {f.notWritable}
            </Text>
            {extra.map((m) => (
              <Tick
                key={m.value}
                label={m.name}
                checked={chosen.has(m.value)}
                disabled={busy}
                onPress={() => toggle(m.value)}
              />
            ))}
          </View>
        ) : null}
        {byRoom.map(([room, list]) => (
          <View key={room}>
            <Text size={12.5} weight={600} color={theme.colors.mut}>
              {room}
            </Text>
            {list.map((c) => (
              <Tick
                key={c.value}
                label={c.name}
                checked={chosen.has(c.value)}
                disabled={busy || (!chosen.has(c.value) && chosen.size >= LOCAL_GROUP_MEMBERS_MAX)}
                onPress={() => toggle(c.value)}
              />
            ))}
          </View>
        ))}
        {problem('members') ? <HomeRuleNote text={problem('members') as string} /> : null}
      </View>
      <View style={{ gap: 4 }} accessibilityRole="radiogroup" accessibilityLabel={f.reading}>
        <Heading>{f.reading}</Heading>
        {readings.map((r) => {
          const on = draft.reading === r.value;
          const Mark = on ? CircleDot : Circle;
          return (
            <Touchable
              key={r.value}
              accessibilityRole="radio"
              accessibilityLabel={r.label}
              accessibilityState={{ checked: on, disabled: busy }}
              disabled={busy}
              feedback="wash"
              ringRadius={10}
              onPress={() => set({ reading: r.value })}
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 4,
              }}
            >
              <Mark size={20} strokeWidth={1.75} color={on ? theme.colors.brand : theme.colors.mut} />
              <Text size={14.5} style={{ flex: 1 }}>
                {r.label}
              </Text>
            </Touchable>
          );
        })}
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {fillWords(f.readingHint, { max: String(HOME_GROUP_READING_MAX) })}
        </Text>
        {problem('reading') ? <HomeRuleNote text={problem('reading') as string} /> : null}
      </View>
      {draft.reading === 'any_on' || draft.reading === 'all_on' ? (
        <FormField
          label={f.helperWord}
          value={draft.word}
          mono
          maxLength={40}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          error={problem('word')}
          hint={draft.word ? fillWords(f.helperHint, { word: draft.word }) : null}
          onChangeText={(word) => {
            setWordTouched(true);
            set({ word: word.toLowerCase() });
          }}
        />
      ) : null}
      {problem('nothing') ? <HomeRuleNote text={problem('nothing') as string} /> : null}
      <Button wrap label={f.preview} busy={busy} onPress={submit} />
      <Button wrap variant="secondary" label={f.cancel} disabled={busy} onPress={onClose} />
    </View>
  );
}

/* The preview, and confirming it -------------------------------------------------------------------------------- */

function Preview({ card, onClose }: { card: Card; onClose: () => void }) {
  const theme = useTheme();
  const { w, o, rooms, change, choose } = card;
  const st = change.state;
  const pw = w.preview;
  const lost = st.status === 'lost' ? (st.expired ? w.lostExpired : w.lost) : null;
  const refused =
    st.status === 'refused' ? homeGroupsRefusalText(st.why, o) : st.status === 'failed' ? w.failed : null;
  useSpoken(lost ?? refused);
  let title = '';
  let body: ReactNode = null;
  if (st.status === 'previewing') {
    title = fillWords(pw.title[st.change.kind], { name: st.name });
    body = (
      <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
        {pw.working}
      </Text>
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
        <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
          {v.lead}
        </Text>
        <View style={{ gap: 6 }}>
          <Heading>{pw.members}</Heading>
          {v.members.map((m) => (
            <View
              key={m.value}
              style={{ gap: 1, paddingVertical: 4 }}
              testID={`home-group-preview-${m.value}`}
            >
              <Text size={14} weight={600}>
                {m.name}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>
                {[m.room, m.change].filter((p): p is string => !!p).join(' · ')}
              </Text>
              <Text size={12.5} color={theme.colors.ink2}>
                {m.before}
              </Text>
              <Text
                size={12.5}
                weight={m.gains || m.loses ? 600 : 400}
                color={m.gains ? theme.colors.warnText : m.loses ? theme.colors.ink : theme.colors.ink2}
              >
                {m.after}
              </Text>
            </View>
          ))}
          {v.membersMore ? (
            <Text size={13} color={theme.colors.mut}>
              {v.membersMore}
            </Text>
          ) : null}
        </View>
        <View style={{ gap: 4 }}>
          {[...v.writes, v.helper].map((line) => (
            <Text key={line} size={14} lh={1.5}>
              {line}
            </Text>
          ))}
        </View>
        <View style={{ gap: 6 }}>
          <Heading>{pw.rules}</Heading>
          {v.noRules ? (
            <Text size={13.5} color={theme.colors.ink2}>
              {v.noRules}
            </Text>
          ) : null}
          {v.rules.map((r) => (
            <View key={r.rule} style={{ gap: 1 }} testID={`home-group-preview-rule-${r.effect}`}>
              <Text size={14} weight={600}>
                {r.name}
              </Text>
              <Text size={13} lh={1.4} color={r.tone === 'warn' ? theme.colors.warnText : theme.colors.ink2}>
                {r.text}
              </Text>
            </View>
          ))}
          {v.rulesMore ? (
            <Text size={13} color={theme.colors.mut}>
              {v.rulesMore}
            </Text>
          ) : null}
        </View>
        {v.nothingBroadens ? <HomeRuleNote text={v.nothingBroadens} /> : null}
        {lost ? (
          <HomeRuleNote text={lost} />
        ) : (
          <Text size={13} lh={1.45} color={expired ? theme.colors.warnText : theme.colors.mut}>
            {expired ? pw.expired : v.holds}
          </Text>
        )}
        {st.status === 'lost' ? (
          st.expired ? (
            <Button wrap label={w.access.readAgain} onPress={onClose} />
          ) : (
            <Button
              wrap
              label={w.retry}
              disabled={change.busy || !choose}
              onPress={() => void change.retry()}
            />
          )
        ) : expired ? (
          <Button wrap label={pw.again} disabled={change.busy || !choose} onPress={again} />
        ) : (
          <Button
            wrap
            label={st.status === 'confirming' ? pw.confirming : v.confirm}
            busy={st.status === 'confirming'}
            disabled={!canConfirm || change.busy}
            accessibilityState={{ disabled: !canConfirm || change.busy, busy: st.status === 'confirming' }}
            onPress={() => void change.confirm()}
          />
        )}
        {st.status !== 'lost' ? (
          <Button
            wrap
            variant="secondary"
            label={pw.back}
            disabled={change.busy}
            onPress={() => change.reset()}
          />
        ) : null}
      </>
    );
  } else if (st.status === 'refused' || st.status === 'failed') {
    title = fillWords(pw.title[st.change.kind], { name: st.name });
    body = (
      <>
        <HomeRuleNote text={refused as string} />
        <Button
          wrap
          label={pw.again}
          disabled={change.busy || !choose}
          onPress={() => void change.preview(st.change, card.revision, st.name)}
        />
        <Button wrap variant="secondary" label={pw.back} onPress={() => change.reset()} />
      </>
    );
  } else return null;
  return (
    <View
      style={{
        gap: 12,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
      }}
      testID={`home-group-flow-${st.status}`}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Text size={15} weight={600} accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </Text>
        <HomeSmallButton ghost label={w.close} disabled={change.busy} onPress={onClose} />
      </View>
      {body}
    </View>
  );
}
