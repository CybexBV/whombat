/**
 * Optional help for one light on the phone (docs/design-handoff/home-assistance/, its phone width): what Home would use
 * before the person agrees, the light's last decision, for owners and admins a suggested daily schedule to decline, edit
 * into a routine of their own or save turned off, the saved routine with Turn on as a separate confirmed step, and Stop
 * using my choices. At phone width the cards stack, the explanation before the decision, every control 48 tall. The
 * simulation label stays at the top. Turning a routine on, off or removing it asks first in a sheet whose Cancel takes a
 * screen reader's focus. Each new screen moves that focus to its heading and says it; an expired review moves it to
 * Check again.
 *
 * Home API 2.13 has no call for any of this: the page and the Routines entry (`AssistanceEntry`) are drawn only where
 * the app was handed a made-up source (the demo world's Home box, `useHomeAssistance`), never on a live Home box and
 * never on shared screens. What each screen shows and what each button does come from the shared journey
 * (`@whombat/client/home-box-app`), so the phone and the web behave the same.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  ASSISTANCE_DAYS,
  type AssistanceAsk,
  type AssistanceCommand,
  type AssistanceDays,
  type AssistanceJourneyState,
  type AssistanceLight,
  type AssistanceNotice,
  type AssistancePlan,
  type AssistanceProposal,
  type AssistanceReport,
  type AssistanceWords,
  assistanceAccessEnded,
  assistanceBlockText,
  assistanceDaysWord,
  assistanceDecisionView,
  assistanceManager,
  assistancePlanLine,
  assistancePlanSummary,
  assistanceReason,
  assistanceScope,
  assistanceUntil,
  assistanceWhy,
  homeAssistanceWords,
} from '@whombat/client/home-box-app';
import { useAssistanceJourney } from '@whombat/client/home-box-app/react';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, ScrollView, View } from 'react-native';
import { useHomeAssistance } from '../../homeBoxApp/device';
import { type HomeRole, useHomeBoxScope } from '../../homeBoxApp/here';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { BackBar, Screen } from '../../ui/headers';
import {
  Armchair,
  CalendarClock,
  CalendarDays,
  CircleAlert,
  CircleHelp,
  CirclePause,
  Clock3,
  LampFloor,
  LockKeyhole,
  Play,
  Power,
  RefreshCw,
  SlidersHorizontal,
  WifiOff,
} from '../../ui/icons';
import { useBottomRoom } from '../../ui/screenBottom';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { SimulationLine } from './HouseholdHandover';
import type { HouseholdBase } from './householdHere';
import {
  HouseholdCard,
  HouseholdMark,
  HouseholdNoticeView,
  HouseholdRowView,
  HouseholdTag,
  HouseholdText,
  useShownSheet,
} from './householdParts';
import { HOME_SIDE, useHomeOptions } from './parts';
import { announce, PILOT_TARGET, PilotActions, PilotButton, PilotEyebrow } from './roomPilotParts';

/** Where the page opens. */
export type AssistancePageStart = 'help' | 'routine' | 'manual';

/** How long a sheet takes to come up, or a new screen to draw, before a screen reader's focus can land in it. */
const FOCUS_AFTER_MS = 450;

type Run = (command: AssistanceCommand) => Promise<void>;

/**
 * The person's session as the journey needs it, and their role, remembered while the connection is away: a dropped
 * connection keeps the page (without its writes) rather than starting again as someone else.
 */
function useAssistanceSession() {
  const here = useHomeBoxScope();
  const state = here?.state ?? null;
  const role = useRef<HomeRole | null>(null);
  if (here?.role) role.current = here.role;
  return { online: state?.phase === 'open', ended: assistanceAccessEnded(state), role: role.current };
}

/** Moves a screen reader's focus to `ref` once `key` changes (and the screen reader is on). */
function useFocusOn(ref: RefObject<View | null>, key: unknown, when: boolean) {
  useEffect(() => {
    void key;
    if (!when) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (!on || !alive) return;
      timer = setTimeout(() => {
        const node = findNodeHandle(ref.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, FOCUS_AFTER_MS);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [ref, key, when]);
}

const NOTICES: Record<AssistanceNotice, (w: AssistanceWords) => { title: string; detail: string }> = {
  ended: (w) => ({ title: w.notice.ended, detail: w.notice.endedDetail }),
  noThanks: (w) => ({ title: w.notice.ended, detail: w.notice.noThanks }),
  declined: (w) => ({ title: w.notice.declined, detail: w.notice.declinedDetail }),
  waiting: (w) => ({ title: w.notice.waiting, detail: w.notice.waitingDetail }),
  saveUnknown: (w) => ({ title: w.notice.saveUnknown, detail: w.notice.saveUnknownDetail }),
  ruleUnknown: (w) => ({ title: w.notice.ruleUnknown, detail: w.notice.ruleUnknownDetail }),
  removed: (w) => ({ title: w.notice.removed, detail: w.notice.removedDetail }),
  notSaved: (w) => ({ title: w.notice.notSaved, detail: w.notice.notSavedDetail }),
};

/** The page's heading for a screen; null where it shows none (access ended). */
function screenTitle(w: AssistanceWords, state: AssistanceJourneyState): string | null {
  const s = state.screen;
  switch (s.kind) {
    case 'locked':
      return null;
    case 'proposal':
      return w.proposal.title;
    case 'form':
      return w.manual.title;
    case 'manualReview':
      return w.manual.reviewTitle;
    case 'saved':
      return state.routine?.enabled ? w.saved.on : w.saved.off;
    default:
      return w.title;
  }
}

/** What a screen reader hears when a screen shows: its heading, or the notice's own title. */
function screenSaid(w: AssistanceWords, state: AssistanceJourneyState): string | null {
  const s = state.screen;
  if (s.kind === 'locked') return w.state.locked;
  if (s.kind === 'notice') return NOTICES[s.notice](w).title;
  if (s.kind === 'error') return s.offline ? w.state.offline : w.state.error;
  return screenTitle(w, state);
}

/** Optional help, its saved routine or a new routine made by hand: the page for every screen of the journey. */
export function HouseholdAssistancePage({
  box,
  start = 'help',
  back,
}: {
  box: string;
  start?: AssistancePageStart;
  back?: string;
}) {
  const o = useHomeOptions();
  const w = homeAssistanceWords(o.locale);
  const navigation = useAppNavigation();
  const bottomRoom = useBottomRoom();
  const source = useHomeAssistance();
  const session = useAssistanceSession();
  // The journey starts once Home said who the person is, or at once when it can't be reached (it says so).
  const ready = session.role !== null || !session.online;
  const { state, run } = useAssistanceJourney(
    source && ready ? source : null,
    { role: session.role, start },
    { online: session.online, ended: session.ended },
  );
  const headRef = useRef<View>(null);
  const checkRef = useRef<View>(null);
  const cancelRef = useRef<View>(null);

  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBox', { box, tab: 'routines' });
  const toRooms = () => navigation.navigate({ name: 'HomeBox', params: { box, tab: 'rooms' }, merge: true });

  const turn = state?.turn ?? 0;
  const kind = state?.screen.kind ?? null;
  const said = state ? screenSaid(w, state) : null;
  // A new screen: its heading takes the screen reader's focus and is said; leaving goes back to Routines. Only a new
  // screen (its turn) does this, with what it shows then.
  const shown = useRef({ kind, said, goBack });
  shown.current = { kind, said, goBack };
  useEffect(() => {
    void turn;
    const now = shown.current;
    if (now.kind === 'left') {
      now.goBack();
      return;
    }
    announce(now.said);
  }, [turn]);
  useFocusOn(headRef, turn, kind !== null && kind !== 'left');
  // An expired or changed review, or a read that failed, is said; Check again takes the focus.
  const expiredWords =
    state?.said === 'expired' ? w.proposal.expired : state?.said === 'changed' ? w.proposal.changed : null;
  useEffect(() => {
    if (expiredWords) announce(expiredWords);
    else if (state?.said === 'error') announce(w.state.error);
  }, [expiredWords, state?.said, w.state.error]);
  useFocusOn(checkRef, expiredWords, expiredWords !== null);
  useFocusOn(cancelRef, state?.ask ?? null, (state?.ask ?? null) !== null);

  const title = !source ? w.title : state ? screenTitle(w, state) : w.title;
  const locked = kind === 'locked';

  return (
    <Screen>
      <BackBar label={back ?? w.act.routines} onPress={goBack} />
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 2,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
      >
        {source && !locked ? <SimulationLine text={w.simulation} /> : null}
        {title ? (
          <View ref={headRef} accessible accessibilityRole="header" accessibilityLabel={title}>
            <Text size={28} weight={700} lh={1.15} tracking={-0.02}>
              {title}
            </Text>
          </View>
        ) : null}
        {!source ? (
          <HouseholdNoticeView
            icon={LockKeyhole}
            text={w.state.unavailable}
            action={{ label: w.act.rooms, icon: Armchair, onPress: toRooms }}
          />
        ) : !state ? (
          <HouseholdNoticeView icon={RefreshCw} text={w.state.loading} />
        ) : (
          <AssistanceBody
            state={state}
            run={run}
            w={w}
            o={o}
            manager={assistanceManager(session.role)}
            checkRef={checkRef}
            onRooms={toRooms}
          />
        )}
      </ScrollView>
      {state ? (
        <AskSheet
          state={state}
          w={w}
          cancelRef={cancelRef}
          onClose={() => void run({ kind: 'close' })}
          onConfirm={() => void run({ kind: 'confirm' })}
        />
      ) : null}
    </Screen>
  );
}

interface BodyProps {
  state: AssistanceJourneyState;
  run: Run;
  w: AssistanceWords;
  o: HomeViewOptions;
  manager: boolean;
  checkRef: RefObject<View | null>;
  onRooms: () => void;
}

/** What each screen shows, below the heading. */
function AssistanceBody(props: BodyProps) {
  const { state, run, w, o, manager, onRooms } = props;
  const s = state.screen;
  const off = state.busy !== null || !state.online;
  const away =
    !state.online && s.kind !== 'error' && s.kind !== 'locked' ? (
      <HouseholdNoticeView icon={WifiOff} text={w.state.offline} />
    ) : null;
  const failed = state.said === 'error' ? <HouseholdNoticeView icon={WifiOff} text={w.state.error} /> : null;
  const grant = state.grant ? <AccessCard state={state} run={run} w={w} o={o} /> : null;
  const canMake =
    manager && state.routine === null && state.blocked === null && state.light !== null && state.online;
  const yourself = (make: boolean) => (
    <DoItYourself
      w={w}
      onRooms={onRooms}
      onMake={make && canMake ? () => void run({ kind: 'manual' }) : null}
      disabled={off}
    />
  );

  switch (s.kind) {
    case 'locked':
      return <HouseholdNoticeView icon={LockKeyhole} text={w.state.locked} />;
    case 'loading':
      return <HouseholdNoticeView icon={RefreshCw} text={w.state.loading} />;
    case 'error':
      return (
        <HouseholdNoticeView
          icon={WifiOff}
          text={s.offline ? w.state.offline : w.state.error}
          action={{
            label: w.act.retry,
            icon: RefreshCw,
            onPress: () => void run({ kind: 'open' }),
          }}
        />
      );
    case 'unavailable':
      return (
        <HouseholdNoticeView
          icon={LockKeyhole}
          text={w.state.unavailable}
          action={{ label: w.act.rooms, icon: Armchair, onPress: onRooms }}
        />
      );
    case 'unverified':
      return (
        <>
          <HouseholdNoticeView icon={CircleHelp} text={w.state.unverified} />
          {yourself(false)}
        </>
      );
    case 'paused':
      return (
        <>
          {away}
          <HouseholdNoticeView icon={CirclePause} text={w.pause.restore} />
          {yourself(false)}
        </>
      );
    case 'entry':
      return (
        <EntryCards state={state} w={w} o={o} manager={manager} onOpen={() => undefined} onRooms={onRooms} />
      );
    case 'permission':
      return (
        <>
          {away}
          <Hero
            kicker={`${s.light.room} · ${w.permission.helpOff}`}
            title={s.light.name}
            text={manager ? w.permission.aboutManager : w.permission.aboutMember}
          />
          <HouseholdCard title={w.permission.privacy}>
            <HouseholdRowView
              row={{
                glyph: 'lock',
                tone: 'sage',
                title: w.permission.justYou,
                detail: w.permission.justYouDetail,
                to: null,
              }}
              first
            />
          </HouseholdCard>
          <HouseholdCard title={w.permission.use}>
            <HouseholdRowView
              icon={Power}
              row={{
                glyph: 'zap',
                tone: 'lilac',
                title: w.permission.choices,
                detail: w.permission.choicesDetail,
                to: null,
              }}
              first
            />
            <HouseholdRowView
              row={{
                glyph: 'history',
                tone: null,
                title: w.permission.last,
                detail: w.permission.lastDetail,
                to: null,
              }}
            />
            <HouseholdRowView
              row={{
                glyph: 'clock',
                tone: null,
                title: w.permission.days,
                detail: w.permission.daysDetail,
                to: null,
              }}
            />
            <Decision
              expired={s.expired ? w.proposal.expired : null}
              limit={null}
              leave={{ label: w.act.noThanks, onPress: () => void run({ kind: 'noThanks' }) }}
              checkRef={props.checkRef}
              onCheck={() => void run({ kind: 'check' })}
              state={state}
              w={w}
            >
              <PilotButton
                label={w.act.allow}
                kind="primary"
                grow
                busy={state.busy === 'allow'}
                disabled={off}
                onPress={() => void run({ kind: 'allow' })}
              />
            </Decision>
          </HouseholdCard>
          {yourself(true)}
        </>
      );
    case 'report':
      return (
        <>
          {away}
          {failed}
          <Hero
            kicker={s.report.light.room}
            title={s.report.light.name}
            text={assistanceReason(w, s.report, manager)}
          >
            <PilotActions top={14}>
              <PilotButton
                label={w.act.check}
                icon={RefreshCw}
                busy={state.busy === 'check'}
                disabled={off}
                onPress={() => void run({ kind: 'check' })}
              />
            </PilotActions>
          </Hero>
          <DecisionCard report={s.report} w={w} />
          {yourself(s.report.conflict === null)}
          {grant}
        </>
      );
    case 'proposal':
      return (
        <>
          {away}
          {failed}
          <WhyCard proposal={s.proposal} w={w} />
          <DecisionCard report={s.report} w={w} />
          <PlanCard light={s.report.light} plan={s.proposal.plan} w={w} effect={w.proposal.effect}>
            <Decision
              expired={s.expired === 'changed' ? w.proposal.changed : s.expired ? w.proposal.expired : null}
              limit={w.proposal.limit}
              leave={{ label: w.act.decline, onPress: () => void run({ kind: 'decline' }) }}
              checkRef={props.checkRef}
              onCheck={() => void run({ kind: 'check' })}
              state={state}
              w={w}
            >
              {manager ? (
                <>
                  <PilotButton
                    label={w.act.edit}
                    icon={SlidersHorizontal}
                    grow
                    busy={state.busy === 'edit'}
                    disabled={off}
                    onPress={() => void run({ kind: 'edit' })}
                  />
                  <PilotButton
                    label={w.act.save}
                    kind="primary"
                    grow
                    busy={state.busy === 'save'}
                    disabled={off}
                    onPress={() => void run({ kind: 'save' })}
                  />
                </>
              ) : null}
            </Decision>
          </PlanCard>
          {grant}
        </>
      );
    case 'form':
      return (
        <>
          {away}
          {failed}
          <ManualForm
            key={state.turn}
            light={s.light}
            draft={s.draft}
            invalid={s.invalid}
            w={w}
            busy={state.busy === 'submit'}
            disabled={off}
            onCancel={() => void run({ kind: 'abandon' })}
            onSubmit={(plan) => void run({ kind: 'submit', plan })}
          />
          {state.grant ? (
            <HouseholdCard title={w.manual.own}>
              <HouseholdText text={w.manual.ownDetail} />
            </HouseholdCard>
          ) : null}
          {grant}
          {yourself(false)}
        </>
      );
    case 'manualReview':
      return (
        <>
          {away}
          {failed}
          {s.conflict ? (
            <HouseholdNoticeView
              icon={CircleAlert}
              tone="warn"
              text={s.conflict === 'another_routine' ? w.report.conflict : w.state.unverified}
            />
          ) : null}
          <PlanCard light={s.light} plan={s.draft} w={w} effect={w.manual.draftOnly}>
            <Decision
              expired={s.expired === 'changed' ? w.proposal.changed : s.expired ? w.proposal.expired : null}
              limit={w.proposal.limit}
              leave={{ label: w.act.cancel, onPress: () => void run({ kind: 'decline' }) }}
              checkRef={props.checkRef}
              onCheck={() => void run({ kind: 'check' })}
              state={state}
              w={w}
            >
              <PilotButton
                label={w.act.edit}
                icon={SlidersHorizontal}
                grow
                busy={state.busy === 'edit'}
                disabled={off}
                onPress={() => void run({ kind: 'edit' })}
              />
              {s.conflict ? null : (
                <PilotButton
                  label={w.act.save}
                  kind="primary"
                  grow
                  busy={state.busy === 'save'}
                  disabled={off}
                  onPress={() => void run({ kind: 'save' })}
                />
              )}
            </Decision>
          </PlanCard>
          {grant}
          {yourself(false)}
        </>
      );
    case 'saved':
      return (
        <>
          {away}
          {failed}
          <SavedCard state={state} run={run} w={w} manager={manager} />
          {grant ?? (
            <HouseholdCard title={w.title}>
              <HouseholdRowView
                row={{
                  glyph: 'lock',
                  tone: 'sage',
                  title: w.saved.helpOff,
                  detail: w.saved.helpOffDetail,
                  to: null,
                }}
                first
              />
            </HouseholdCard>
          )}
          {yourself(false)}
        </>
      );
    case 'notice': {
      const words = NOTICES[s.notice](w);
      const read =
        s.notice === 'waiting'
          ? ({ kind: 'readStatus', label: w.act.check } as const)
          : s.notice === 'saveUnknown' || s.notice === 'ruleUnknown'
            ? ({ kind: 'readRules', label: w.act.checkRoutines } as const)
            : null;
      const view = s.notice === 'ended' && manager && state.routine;
      return (
        <>
          {away}
          {failed}
          <Hero kicker={state.light?.room ?? w.title} title={words.title} text={words.detail}>
            {read || view ? (
              <PilotActions top={14}>
                {read ? (
                  <PilotButton
                    label={read.label}
                    icon={RefreshCw}
                    busy={state.busy === read.kind}
                    disabled={off}
                    onPress={() => void run({ kind: read.kind })}
                  />
                ) : null}
                {view ? (
                  <PilotButton
                    label={w.act.viewRoutine}
                    icon={CalendarClock}
                    disabled={off}
                    onPress={() => void run({ kind: 'detail' })}
                  />
                ) : null}
              </PilotActions>
            ) : null}
          </Hero>
          {grant}
          {read ? null : yourself(true)}
        </>
      );
    }
    default:
      return null;
  }
}

/** The light first: its room (and whether help is on), its name, and a line about it. */
function Hero({
  kicker,
  title,
  text,
  children,
}: {
  kicker: string;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <HouseholdCard lit>
      <PilotEyebrow icon={LampFloor} text={kicker} color={theme.colors.brand} />
      <Text
        size={22}
        weight={700}
        lh={1.2}
        tracking={-0.01}
        accessibilityRole="header"
        style={{ marginTop: 10 }}
      >
        {title}
      </Text>
      <HouseholdText text={text} top={8} />
      {children}
    </HouseholdCard>
  );
}

/**
 * The decision's buttons, after the explanation: the review's time limit and the buttons, or once it expired (or
 * changed) the note with the way out and Check again, which takes the screen reader's focus.
 */
function Decision({
  expired,
  limit,
  leave,
  checkRef,
  onCheck,
  state,
  w,
  children,
}: {
  expired: string | null;
  limit: string | null;
  leave: { label: string; onPress: () => void };
  checkRef: RefObject<View | null>;
  onCheck: () => void;
  state: AssistanceJourneyState;
  w: AssistanceWords;
  children: ReactNode;
}) {
  const theme = useTheme();
  const off = state.busy !== null || !state.online;
  const leaveButton = (
    <PilotButton
      label={leave.label}
      grow
      busy={state.busy === 'decline' || state.busy === 'noThanks'}
      disabled={off}
      onPress={leave.onPress}
    />
  );
  return (
    <View style={{ marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      {expired ? (
        <>
          <View style={{ marginTop: 10 }}>
            <HouseholdNoticeView icon={Clock3} text={expired} />
          </View>
          <PilotActions top={12}>
            {leaveButton}
            <View ref={checkRef} style={{ flexGrow: 1 }}>
              <PilotButton
                label={w.act.check}
                icon={RefreshCw}
                kind="primary"
                grow
                busy={state.busy === 'check'}
                disabled={off}
                onPress={onCheck}
              />
            </View>
          </PilotActions>
        </>
      ) : (
        <>
          {limit ? (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 }}
              accessible
              accessibilityLabel={limit}
            >
              <Clock3 size={16} color={theme.colors.mut} strokeWidth={1.75} />
              <Text size={14} lh={1.4} color={theme.colors.mut} style={{ flex: 1 }}>
                {limit}
              </Text>
            </View>
          ) : null}
          <PilotActions top={14}>
            {leaveButton}
            {children}
          </PilotActions>
        </>
      )}
    </View>
  );
}

/** The light's last decision as Home recorded it then: its trigger, hold, request and result, or Unknown. */
function DecisionCard({ report, w }: { report: AssistanceReport; w: AssistanceWords }) {
  const theme = useTheme();
  const view = assistanceDecisionView(w, report.decision);
  if (view.kind === 'unknown')
    return (
      <HouseholdCard title={view.title}>
        <HouseholdRowView
          row={{ glyph: 'help', tone: null, title: view.label, detail: view.text, to: null }}
          first
        />
      </HouseholdCard>
    );
  return (
    <HouseholdCard title={view.title}>
      <View style={{ marginBottom: 6 }}>
        {view.facts.map((fact, i) => (
          <View
            key={fact.label}
            accessible
            accessibilityLabel={`${fact.label}: ${fact.value}`}
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              gap: 12,
              paddingVertical: 11,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={15} lh={1.4} color={theme.colors.ink2}>
              {fact.label}
            </Text>
            <Text size={15} weight={600} lh={1.4} style={{ textAlign: 'right', flexShrink: 1 }}>
              {fact.value}
            </Text>
          </View>
        ))}
      </View>
      <HouseholdText text={view.note} top={4} />
      <View style={{ height: 10 }} />
    </HouseholdCard>
  );
}

/** Why the suggested time: the number of days Home saw and the quarter hour, never single moments. */
function WhyCard({ proposal, w }: { proposal: AssistanceProposal; w: AssistanceWords }) {
  const why = assistanceWhy(w, proposal);
  return (
    <HouseholdCard title={why.title}>
      <HouseholdRowView
        icon={CalendarDays}
        row={{ glyph: 'calendar', tone: 'lilac', title: why.days, detail: why.detail, to: null }}
        first
      />
      <HouseholdText text={why.explain} />
      <View style={{ height: 10 }} />
    </HouseholdCard>
  );
}

/** The schedule for the light: its time, days and action, that guests skip it and that a manual change comes first. */
function Schedule({
  light,
  plan,
  w,
  heading = true,
}: {
  light: AssistanceLight;
  plan: AssistancePlan;
  w: AssistanceWords;
  heading?: boolean;
}) {
  const theme = useTheme();
  const line = assistancePlanLine(w, plan);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <HouseholdMark glyph="lamp" tone="amber" size={40} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <PilotEyebrow text={light.room} />
          <Text
            size={22}
            weight={700}
            lh={1.2}
            tracking={-0.01}
            {...(heading && { accessibilityRole: 'header' as const })}
            style={{ marginTop: 4 }}
          >
            {light.name}
          </Text>
        </View>
      </View>
      <View
        accessible
        accessibilityLabel={`${plan.at}, ${line}`}
        testID="assistance-plan"
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          columnGap: 12,
          rowGap: 6,
          marginTop: 16,
          marginBottom: 4,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: theme.radii.panel,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Clock3 size={22} color={theme.colors.brand} strokeWidth={1.75} />
        <Text size={22} weight={500} mono lh={1.2}>
          {plan.at}
        </Text>
        <Text size={16} weight={600} lh={1.35} style={{ flexShrink: 1 }}>
          {line}
        </Text>
      </View>
      <HouseholdRowView
        row={{ glyph: 'users', tone: null, title: w.plan.skips, detail: w.plan.onlyLight, to: null }}
        first
      />
      <HouseholdRowView
        row={{ glyph: 'shield', tone: null, title: w.plan.manualFirst, detail: w.plan.hold, to: null }}
      />
    </>
  );
}

/** A line under a hairline that says what saving or turning on does. */
function Effect({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 15 }}>
      <Text size={15.5} weight={500} lh={1.5}>
        {text}
      </Text>
    </View>
  );
}

/** The suggestion or the person's own routine: the schedule, what saving does, then the decision. */
function PlanCard({
  light,
  plan,
  w,
  effect,
  children,
}: {
  light: AssistanceLight;
  plan: AssistancePlan;
  w: AssistanceWords;
  effect: string;
  children: ReactNode;
}) {
  return (
    <HouseholdCard>
      <Schedule light={light} plan={plan} w={w} />
      <Effect text={effect} />
      {children}
    </HouseholdCard>
  );
}

/** “Your permission”: the light and until when, and Stop using my choices. */
function AccessCard({
  state,
  run,
  w,
  o,
}: {
  state: AssistanceJourneyState;
  run: Run;
  w: AssistanceWords;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const grant = state.grant;
  if (!grant) return null;
  const line = `${assistanceScope(w, grant.light)} · ${assistanceUntil(w, grant.expires, o)}`;
  return (
    <HouseholdCard title={w.access.title} right={<HouseholdTag text={w.access.on} tone="sage" />}>
      <View
        accessible
        accessibilityLabel={line}
        testID="assistance-grant"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2, marginBottom: 8 }}
      >
        <LampFloor size={17} color={theme.colors.ink2} strokeWidth={1.75} />
        <Text size={15} lh={1.45} style={{ flex: 1 }}>
          {line}
        </Text>
      </View>
      <HouseholdText text={w.access.detail} />
      <PilotActions top={12}>
        <PilotButton
          label={w.act.withdraw}
          icon={LockKeyhole}
          grow
          busy={state.busy === 'withdraw'}
          disabled={state.busy !== null || !state.online}
          onPress={() => void run({ kind: 'withdraw' })}
        />
      </PilotActions>
      <View style={{ height: 12 }} />
    </HouseholdCard>
  );
}

/** “Do it yourself”: the room's own controls always, and Make a routine where the person may make one. */
function DoItYourself({
  w,
  onRooms,
  onMake,
  disabled = false,
}: {
  w: AssistanceWords;
  onRooms: () => void;
  onMake: (() => void) | null;
  disabled?: boolean;
}) {
  return (
    <HouseholdCard title={w.entry.manual}>
      <HouseholdRowView
        row={{
          glyph: 'armchair',
          tone: null,
          title: w.entry.controls,
          detail: w.entry.wallSwitch,
          to: { kind: 'place', place: 'rooms' },
        }}
        first
        onOpen={onRooms}
      />
      {onMake && !disabled ? (
        <HouseholdRowView
          icon={CalendarClock}
          row={{
            glyph: 'calendar',
            tone: null,
            title: w.entry.make,
            detail: w.entry.makeDetail,
            to: { kind: 'place', place: 'routines' },
          }}
          onOpen={onMake}
        />
      ) : null}
    </HouseholdCard>
  );
}

/** A choice of a few, side by side, 48 tall, the chosen one filled. */
function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ marginTop: 16 }}>
      <Text size={15.5} weight={600} lh={1.4} style={{ marginBottom: 6 }}>
        {label}
      </Text>
      <View accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {options.map((option) => {
          const chosen = option.value === value;
          const color = chosen ? theme.colors.btnfg : theme.colors.ink;
          return (
            <Touchable
              key={option.value}
              accessibilityRole="button"
              accessibilityLabel={`${label}: ${option.label}`}
              accessibilityState={{ selected: chosen }}
              feedback={chosen ? 'none' : 'wash'}
              ringRadius={theme.radii.button}
              onPress={() => onChange(option.value)}
              style={{
                flexGrow: 1,
                minHeight: PILOT_TARGET,
                minWidth: PILOT_TARGET,
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 9,
                paddingHorizontal: 12,
                borderRadius: theme.radii.button,
                borderWidth: 1,
                borderColor: chosen ? theme.colors.btn : theme.colors.line2,
                backgroundColor: chosen ? theme.colors.btn : 'transparent',
              }}
            >
              <Text size={15} weight={600} lh={1.25} color={color} style={{ textAlign: 'center' }}>
                {option.label}
              </Text>
            </Touchable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * Make a routine: the time (typed, `21:30`), the days and on or off. The journey checks the time; one it doesn't take
 * says so under the field and sends nothing.
 */
function ManualForm({
  light,
  draft,
  invalid,
  w,
  busy,
  disabled,
  onCancel,
  onSubmit,
}: {
  light: AssistanceLight;
  draft: AssistancePlan;
  invalid: boolean;
  w: AssistanceWords;
  busy: boolean;
  disabled: boolean;
  onCancel: () => void;
  onSubmit: (plan: AssistancePlan) => void;
}) {
  const theme = useTheme();
  const [at, setAt] = useState(draft.at);
  const [days, setDays] = useState<AssistanceDays>(draft.days);
  const [on, setOn] = useState(draft.on);
  const submit = () => onSubmit({ at: at.trim(), days, on });
  return (
    <HouseholdCard>
      <PilotEyebrow icon={Armchair} text={light.room} />
      <Text
        size={22}
        weight={700}
        lh={1.2}
        tracking={-0.01}
        accessibilityRole="header"
        style={{ marginTop: 6 }}
      >
        {light.name}
      </Text>
      <View style={{ marginTop: 16 }}>
        <Text size={15.5} weight={600} lh={1.4} style={{ marginBottom: 6 }}>
          {w.manual.time}
        </Text>
        <TextInput
          testID="assistance-time"
          value={at}
          onChangeText={setAt}
          onSubmitEditing={submit}
          accessibilityLabel={w.manual.time}
          {...(invalid && { accessibilityHint: w.manual.badTime })}
          keyboardType="numbers-and-punctuation"
          returnKeyType="done"
          maxLength={5}
          placeholder="21:30"
          placeholderTextColor={theme.colors.mut}
          cursorColor={theme.colors.ink}
          selectionColor={theme.colors.brand}
          style={{
            minHeight: PILOT_TARGET,
            paddingHorizontal: 12,
            borderRadius: theme.radii.button,
            borderWidth: 1,
            borderColor: invalid ? theme.colors.warn : theme.colors.mut,
            backgroundColor: theme.colors.sf,
            color: theme.colors.ink,
            ...textMetrics({ size: 16, family: 'mono' }),
            includeFontPadding: false,
          }}
        />
        {invalid ? (
          <Text
            size={14.5}
            lh={1.45}
            color={theme.colors.warnText}
            accessibilityLiveRegion="polite"
            style={{ marginTop: 6 }}
          >
            {w.manual.badTime}
          </Text>
        ) : null}
      </View>
      <Choice
        label={w.manual.repeat}
        options={ASSISTANCE_DAYS.map((d) => ({ value: d, label: assistanceDaysWord(w, d) }))}
        value={days}
        onChange={setDays}
      />
      <Choice
        label={w.manual.action}
        options={[
          { value: 'off', label: w.act.turnOff },
          { value: 'on', label: w.act.turnOn },
        ]}
        value={on ? 'on' : 'off'}
        onChange={(v) => setOn(v === 'on')}
      />
      <View style={{ marginTop: 8 }}>
        <HouseholdRowView
          row={{ glyph: 'users', tone: null, title: w.plan.skips, detail: w.plan.hold, to: null }}
          first
        />
      </View>
      <Effect text={w.manual.checks} />
      <PilotActions top={14}>
        <PilotButton label={w.act.cancel} grow disabled={busy} onPress={onCancel} />
        <PilotButton
          label={w.act.review}
          kind="primary"
          grow
          busy={busy}
          disabled={disabled}
          onPress={submit}
        />
      </PilotActions>
    </HouseholdCard>
  );
}

/** The saved routine: on or off, what keeps it from being turned on, Remove, and the switch, each asked first. */
function SavedCard({
  state,
  run,
  w,
  manager,
}: {
  state: AssistanceJourneyState;
  run: Run;
  w: AssistanceWords;
  manager: boolean;
}) {
  const routine = state.routine;
  if (!routine) return null;
  const off = state.busy !== null || !state.online;
  const blocked = state.blocked;
  const status =
    blocked === 'restore' ? w.saved.restore : routine.enabled ? w.saved.onDetail : w.saved.offDetail;
  const ask = (which: AssistanceAsk) => () => void run({ kind: 'ask', ask: which });
  const canRemove = manager && !routine.enabled && blocked !== 'restore';
  const canEnable = manager && !routine.enabled && blocked === null;
  const canDisable = manager && routine.enabled && blocked !== 'restore';
  return (
    <HouseholdCard>
      <Schedule light={routine.light} plan={routine.plan} w={w} />
      <Effect text={status} />
      {blocked ? (
        <View style={{ marginTop: 12 }}>
          <HouseholdNoticeView
            icon={CirclePause}
            text={assistanceBlockText(w, blocked)}
            action={
              state.online
                ? { label: w.act.check, icon: RefreshCw, onPress: () => void run({ kind: 'check' }) }
                : null
            }
          />
        </View>
      ) : null}
      {canRemove || canEnable || canDisable ? (
        <PilotActions top={14}>
          {canRemove ? (
            <PilotButton label={w.act.remove} grow disabled={off} onPress={ask('remove')} />
          ) : null}
          {canEnable ? (
            <PilotButton
              label={w.act.enable}
              icon={Play}
              kind="primary"
              grow
              disabled={off}
              onPress={ask('enable')}
            />
          ) : null}
          {canDisable ? (
            <PilotButton label={w.act.disable} icon={Power} grow disabled={off} onPress={ask('disable')} />
          ) : null}
        </PilotActions>
      ) : null}
      <View style={{ height: 12 }} />
    </HouseholdCard>
  );
}

/**
 * Turn on, turn off or remove the saved routine, as a bottom sheet: the simulation label, the schedule, what happens,
 * then Cancel (where a screen reader starts) and the action. Back and the backdrop close it without acting.
 */
function AskSheet({
  state,
  w,
  cancelRef,
  onClose,
  onConfirm,
}: {
  state: AssistanceJourneyState;
  w: AssistanceWords;
  cancelRef: RefObject<View | null>;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const theme = useTheme();
  const open = state.ask !== null && state.screen.kind === 'saved' && state.routine !== null;
  const ask = useShownSheet(open ? state.ask : null);
  const routine = state.routine;
  const busy = state.busy === 'confirm';
  const title = ask ? w.ask[ask] : w.act.enable;
  const detail =
    ask === 'remove' ? w.ask.removeDetail : ask === 'disable' ? w.ask.disableDetail : w.ask.enableDetail;
  const confirm = ask === 'remove' ? w.act.removeConfirm : ask === 'disable' ? w.act.turnOff : w.act.turnOn;
  return (
    <Sheet visible={open} onClose={onClose} label={title} dismissible={!busy} maxHeight="90%">
      {ask && routine ? (
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12 }}>
          <Text size={23} weight={700} lh={1.15} tracking={-0.02} accessibilityRole="header">
            {title}
          </Text>
          <View style={{ marginTop: 10, marginBottom: 14 }}>
            <SimulationLine text={w.simulation} />
          </View>
          <Schedule light={routine.light} plan={routine.plan} w={w} heading={false} />
          <HouseholdText text={`${detail} ${w.ask.stays}`} top={12} />
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: 8,
              marginTop: 18,
              paddingTop: 16,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Touchable
              ref={cancelRef}
              accessibilityRole="button"
              accessibilityLabel={w.act.cancel}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              feedback="wash"
              ringRadius={theme.radii.button}
              onPress={onClose}
              style={{
                flexGrow: 1,
                minHeight: PILOT_TARGET,
                minWidth: PILOT_TARGET,
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 9,
                paddingHorizontal: 16,
                borderRadius: theme.radii.button,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                opacity: busy ? 0.55 : 1,
              }}
            >
              <Text size={15} weight={600} lh={1.25}>
                {w.act.cancel}
              </Text>
            </Touchable>
            <PilotButton
              label={confirm}
              kind="primary"
              grow
              busy={busy}
              disabled={!state.online}
              onPress={onConfirm}
            />
          </View>
        </SheetScrollView>
      ) : null}
    </Sheet>
  );
}

/* Routines' entry ------------------------------------------------------------------------------------------------- */

/**
 * The cards Routines starts with where the app was handed optional help: “Your choices” (Optional help with whether it
 * is on and until when, or the pause after a restore; for owners and admins the light's saved routine) and “Do it
 * yourself” (Room controls, and Make a routine). Reads Home again each time Routines shows. Nothing where the app has
 * no source, or before Home said who the person is.
 */
export function AssistanceEntry({ base }: { base: HouseholdBase }) {
  const navigation = useAppNavigation();
  const source = useHomeAssistance();
  const session = useAssistanceSession();
  const here = useHomeBoxScope();
  const w = homeAssistanceWords(base.o.locale);
  const { state, run } = useAssistanceJourney(
    source && session.role !== null ? source : null,
    { role: session.role, start: 'entry' },
    { online: session.online, ended: session.ended },
  );
  // Back from the help page: read again, so the entry says what Home says now.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const listen = (navigation as { addListener?: (event: 'focus', cb: () => void) => () => void })
      .addListener;
    if (!listen) return;
    return listen.call(navigation, 'focus', () => void runRef.current({ kind: 'open' }));
  }, [navigation]);
  if (!source || !state || !here) return null;
  const open = (start: AssistancePageStart) =>
    navigation.navigate('HomeBoxAssistance', { box: here.box, start, back: w.act.routines });
  return (
    <EntryCards
      state={state}
      w={w}
      o={base.o}
      manager={assistanceManager(session.role)}
      onOpen={open}
      onRooms={() => base.go({ kind: 'place', place: 'rooms' })}
      onRetry={() => void run({ kind: 'open' })}
    />
  );
}

function EntryCards({
  state,
  w,
  o,
  manager,
  onOpen,
  onRooms,
  onRetry,
}: {
  state: AssistanceJourneyState;
  w: AssistanceWords;
  o: HomeViewOptions;
  manager: boolean;
  onOpen: (start: AssistancePageStart) => void;
  onRooms: () => void;
  onRetry?: () => void;
}) {
  const s = state.screen;
  // Access ended: Routines' own line says so; nothing private stays.
  if (s.kind === 'locked') return null;
  const routine = manager ? state.routine : null;
  const canMake =
    manager &&
    !routine &&
    state.blocked === null &&
    state.light !== null &&
    state.online &&
    s.kind === 'entry';
  let first: ReactNode;
  if (s.kind === 'loading') first = <HouseholdText text={w.state.loading} top={6} />;
  else if (s.kind === 'error')
    first = (
      <View style={{ marginVertical: 6 }}>
        <HouseholdNoticeView
          icon={WifiOff}
          text={s.offline ? w.state.offline : w.state.error}
          action={onRetry ? { label: w.act.retry, icon: RefreshCw, onPress: onRetry } : null}
        />
      </View>
    );
  else if (s.kind === 'unavailable') first = <HouseholdText text={w.state.unavailable} top={6} />;
  else if (s.kind === 'unverified') first = <HouseholdText text={w.state.unverified} top={6} />;
  else if (state.blocked === 'restore' || s.kind === 'paused')
    first = (
      <View style={{ marginVertical: 6 }}>
        <HouseholdNoticeView icon={CirclePause} text={w.pause.restore} />
      </View>
    );
  else
    first = (
      <HouseholdRowView
        icon={LampFloor}
        row={{
          glyph: 'lamp',
          tone: 'lilac',
          title: w.title,
          detail: state.grant
            ? `${assistanceScope(w, state.grant.light)} · ${assistanceUntil(w, state.grant.expires, o)}`
            : w.entry.off,
          to: { kind: 'place', place: 'routines' },
        }}
        first
        onOpen={() => onOpen('help')}
      />
    );
  return (
    <>
      <HouseholdCard title={w.entry.choices}>
        {first}
        {routine ? (
          <HouseholdRowView
            icon={CalendarClock}
            row={{
              glyph: 'calendar',
              tone: null,
              title: assistanceScope(w, routine.light),
              detail: `${assistancePlanSummary(w, routine.plan)} · ${
                routine.enabled ? w.entry.routineOn : w.entry.routineOff
              }`,
              to: { kind: 'place', place: 'routines' },
            }}
            onOpen={() => onOpen('routine')}
          />
        ) : null}
      </HouseholdCard>
      <DoItYourself w={w} onRooms={onRooms} onMake={canMake ? () => onOpen('manual') : null} />
    </>
  );
}
