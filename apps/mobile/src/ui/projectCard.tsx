/**
 * A software project Whombat runs from this thread (Whombat docs/decisions/projects.md), on the phone: pinned under the
 * thread's header, so the chat with the assistant runs from its last message straight into the reply box. It says one
 * thing, what is happening now: the task at work (or the checks, or why it waits for the person) and, under it, where,
 * who and how long. Tapped it opens the project's own screen (its plan as a project: the whole project); a Whombat that
 * sends no plan with the project opens it in place instead, with the step's way to done, the task list of whoever works
 * on it, their helpers, GitHub's checks while the step waits for them and what comes next. Opened in place it folds
 * itself when the keyboard comes up, and stays as the person left it for the rest of the app's session.
 *
 * Its one button is the person's: Pause while it runs, Carry on (or Try again) while it is paused; the project's threads
 * stay Whombat's to drive. A project paused for more than a day is one slim line. The strip, the button and Open in T3
 * Code are at least 44pt (iOS) / 48dp (Android).
 */
import {
  handoffMinutes,
  handoffWords,
  type ProjectCardView,
  type ProjectWayItem,
  problemText,
  projectCard,
  projectPlanWords,
  projectTicks,
  projectWorkWords,
} from '@whombat/client';
import { useProjectControl } from '@whombat/client/react';
import type { ProjectWork } from '@whombat/core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Keyboard, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { useOpenUrl } from '../navigation/hooks';
import { showFailure, showNotThrough } from '../screens/feedback';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from './glanceColors';
import { Check, ChevronDown, ChevronUp, ExternalLink, X } from './icons';
import { Button } from './primitives';
import { Touchable } from './Touchable';

type Theme = ReturnType<typeof useTheme>;

/** The clock a project's words count from: it moves every 30 seconds while `on` (someone works, or a step waits). */
export function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** Open or folded, per project in its thread, for as long as the app runs: folded until the person opens it. */
const opened = new Map<string, boolean>();

/** A press of a project card's button: what it asks the Whombat for. */
export type ProjectPress = (work: ProjectWork, action: 'pause' | 'resume') => void;

/**
 * The cards' buttons for a conversation: the card changes at once, and a press that didn't go through (the project
 * moved on meanwhile, the Whombat is away) says why while the card goes back to how the Whombat has it. `pressing` is
 * the project whose press is on its way.
 */
export function useProjectPress(
  slug: string,
  conversationId: string | null | undefined,
): { press: ProjectPress; pressing: string | null } {
  const { rawLocale } = useI18n();
  const control = useProjectControl(slug, conversationId ?? '');
  const press: ProjectPress = (work, action) => {
    if (!conversationId) return;
    const failed = projectWorkWords(rawLocale).failed[action];
    // A Carry on says which pause it ends, so a second press after the project stopped again does nothing twice.
    const body = {
      projectId: work.id,
      action,
      ...(action === 'resume' && work.pausedAt ? { pausedAt: work.pausedAt } : {}),
    };
    control.mutateAsync(body).then(
      (r) => {
        if (r.status !== 'ok') showNotThrough(r, failed, rawLocale);
      },
      (err: unknown) => showFailure(problemText(err, failed, rawLocale), rawLocale),
    );
  };
  return { press, pressing: control.isPending ? (control.variables?.projectId ?? null) : null };
}

/** Folded again as the keyboard comes up: iOS says it before the keyboard moves, Android once it is there. */
function useFoldsForKeyboard(fold: () => void) {
  useEffect(() => {
    const sub = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', fold);
    return () => sub.remove();
  }, [fold]);
}

/** The live green as a halo around a mark, as the reference's `--halo`. */
const halo = (theme: Theme) => `0 0 0 4px ${tint(theme.colors.ok, theme.dark ? 0.22 : 0.18)}`;

/** Whether its part opened in place has anything to show beyond the head: what `WorkBody` draws. */
const hasBody = (view: ProjectCardView) =>
  !!(
    view.way ||
    view.thread?.url ||
    view.tasks ||
    view.helpers.length ||
    view.checks ||
    (view.tone === 'live' && view.activity) ||
    view.waited ||
    view.beside.length ||
    view.waiting ||
    view.next
  );

/**
 * The strip's second line with the clock of whoever works on the step: “Task 1 of 8 · Gemini 4 Neon is building · 4m”,
 * the clock before “Nothing needed from you” when the line ends with it.
 */
export function withClock(sub: string, clock: string | null, quiet: string): string {
  if (!clock) return sub;
  if (!sub) return clock;
  if (sub === quiet) return `${clock} · ${quiet}`;
  if (sub.endsWith(` · ${quiet}`)) return `${sub.slice(0, -quiet.length)}${clock} · ${quiet}`;
  return `${sub} · ${clock}`;
}

/** A link in the part opened in place: drawn as small as the reference's, touched over 48dp by its `hitSlop`. */
const LINK_HEIGHT = 32;

export function ProjectWorkBar({
  work,
  agent,
  onOpenPlan,
  onPress = null,
  pressing = false,
}: {
  work: ProjectWork;
  /** The assistant's name, for what to tell it while the project waits for the person. */
  agent?: string | null;
  /** Opens the project's plan: the whole project. */
  onOpenPlan?: (planId: string) => void;
  /** The card's button pressed; no button without it. */
  onPress?: ProjectPress | null;
  /** Its press is on its way: the button waits. */
  pressing?: boolean;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const { height } = useWindowDimensions();
  const key = `${work.conversationId}/${work.rootId ?? ''}/${work.id}`;
  const [open, setOpenState] = useState(() => opened.get(key) ?? false);
  const setOpen = (next: boolean) => {
    opened.set(key, next);
    setOpenState(next);
  };
  useFoldsForKeyboard(
    useCallback(() => {
      opened.set(key, false);
      setOpenState(false);
    }, [key]),
  );
  // A builder or reviewer at work makes it tick, and so does a step that says how long it has waited.
  const now = useClock(projectTicks(work));
  const view = projectCard(work, now, rawLocale, agent);
  // A long pause shows as one slim line until the person taps it.
  const [unfolded, setUnfolded] = useState(false);
  const warn = view.tone === 'warn';
  const live = view.tone === 'live';
  const words = projectWorkWords(rawLocale);
  // With its plan the strip is a door to the whole project; a Whombat that sends none opens it in place.
  const planId = onOpenPlan ? view.planId : null;
  const openProject = planId && onOpenPlan ? () => onOpenPlan(planId) : null;
  const body = !openProject && hasBody(view);
  const inPlace = open && body;
  // Opened in place, the head says which step it is and how long it has been worked on; with GitHub's checks running,
  // or folded, what is being done now.
  const stepHead = inPlace && !view.checks;
  const clock = view.since !== null ? handoffMinutes(view.since, now) : null;
  const top = stepHead
    ? [view.stepLine, view.stepTitle ?? (view.stepLine ? null : view.title)].filter(Boolean).join(' · ')
    : view.headline;
  const under = stepHead
    ? [view.label, clock ?? view.waitTime].filter(Boolean).join(' · ')
    : withClock(view.sub, clock, words.noAction);
  const opensHint = projectPlanWords(rawLocale).open;
  const control =
    view.control && onPress ? (
      <View style={{ paddingRight: 8 }} testID={`project-control-${view.control.kind}`}>
        <Button
          label={view.control.label}
          variant="secondary"
          busy={pressing}
          onPress={() => view.control && onPress(work, view.control.action)}
          accessibilityHint={view.title}
        />
      </View>
    ) : null;
  if (view.longPaused && !unfolded)
    return (
      <View
        testID="project-work-slim"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          borderWidth: 1,
          borderColor: theme.colors.line2,
          borderRadius: 14,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Touchable
          onPress={
            openProject ??
            (() => {
              setUnfolded(true);
              setOpen(true);
            })
          }
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={openProject ? undefined : { expanded: false }}
          accessibilityLabel={[view.title, view.pausedLine].filter(Boolean).join('. ')}
          accessibilityHint={openProject ? opensHint : words.show}
          ringRadius={13}
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            minHeight: 48,
            paddingLeft: 12,
            paddingRight: 6,
          }}
        >
          <StateMark tone="calm" />
          <Text size={13.5} lh={1.3} numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
            <Text size={13.5} weight={600} color={theme.colors.ink}>
              {view.title}
            </Text>
            <Text size={13.5} color={theme.colors.mut}>
              {` · ${view.pausedLine ?? ''}`}
            </Text>
          </Text>
          {openProject ? null : <ChevronDown size={16} color={theme.colors.mut} />}
        </Touchable>
        {control}
      </View>
    );
  return (
    <View
      testID={`project-work-${view.tone}`}
      style={{
        borderWidth: 1,
        borderColor: warn ? theme.colors.warn : theme.colors.line2,
        borderRadius: 14,
        backgroundColor: theme.colors.sf,
        boxShadow: `0 6px 18px -14px ${theme.colors.ov}`,
      }}
    >
      <View
        style={{
          borderRadius: 13,
          overflow: 'hidden',
          backgroundColor: warn ? tint(theme.colors.warn, theme.dark ? 0.09 : 0.08) : undefined,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Touchable
            onPress={openProject ?? (() => setOpen(!open))}
            disabled={!openProject && !body}
            feedback="wash"
            accessibilityRole="button"
            accessibilityState={body ? { expanded: open } : undefined}
            accessibilityLabel={[view.spoken, view.headline].join('. ')}
            accessibilityHint={openProject ? opensHint : body ? (open ? words.hide : words.show) : undefined}
            ringRadius={13}
            testID="project-work-strip"
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              minHeight: 52,
              paddingVertical: 8,
              paddingLeft: 12,
              paddingRight: body || control ? 6 : 12,
            }}
          >
            <StateMark tone={view.tone} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text
                size={14}
                weight={600}
                lh={1.3}
                color={warn ? theme.colors.warnText : theme.colors.ink}
                // Only what the person must do may take a second line.
                numberOfLines={warn && !stepHead ? 2 : 1}
                testID="project-work-headline"
              >
                {top}
              </Text>
              {under ? (
                <Text
                  size={12.5}
                  lh={1.3}
                  color={theme.colors.mut}
                  numberOfLines={1}
                  testID="project-work-sub"
                >
                  {under}
                </Text>
              ) : null}
            </View>
            {body ? (
              <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                {open ? (
                  <ChevronUp size={16} color={theme.colors.mut} />
                ) : (
                  <ChevronDown size={16} color={theme.colors.mut} />
                )}
              </View>
            ) : null}
          </Touchable>
          {control}
        </View>
        {inPlace ? (
          <ScrollView
            style={{
              maxHeight: Math.round(height * 0.4),
              flexGrow: 0,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
            contentContainerStyle={{ paddingTop: 10, paddingBottom: 12, paddingHorizontal: 12, gap: 8 }}
            testID="project-work-body"
          >
            <WorkBody view={view} work={work} live={live} />
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

/** The project opened in place, on a Whombat that sends no plan with it: what the project's screen shows of the step. */
function WorkBody({ view, work, live }: { view: ProjectCardView; work: ProjectWork; live: boolean }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const url = view.thread?.url ?? null;
  return (
    <>
      {view.way ? <ProjectWay way={view.way} /> : null}
      {view.tasks || view.helpers.length || view.checks ? (
        <ProjectWorkRows view={view} />
      ) : live && view.activity ? (
        <ActivityLine text={view.ago ? `${view.activity} · ${view.ago}` : view.activity} />
      ) : null}

      {view.waited && !view.tasks ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ width: 18, alignItems: 'center', paddingTop: 7 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.mut }} />
          </View>
          <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }} testID="project-waited">
            {view.waited}
          </Text>
        </View>
      ) : null}

      <BesideRows view={view} />

      {view.waiting ? (
        <Text
          size={13.5}
          lh={1.4}
          color={view.tone === 'warn' ? theme.colors.warnText : theme.colors.ink2}
          testID="project-waiting"
        >
          {view.waiting}
        </Text>
      ) : null}

      {view.next || url ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingTop: 2,
          }}
        >
          <Text size={12.5} color={theme.colors.mut} numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
            {view.next ? <NextLine line={view.next} title={work.next?.title ?? null} /> : ''}
          </Text>
          {url ? (
            <Touchable
              onPress={() => openUrl(url)}
              feedback="wash"
              accessibilityRole="link"
              accessibilityLabel={handoffWords(rawLocale).openInT3Code}
              ringRadius={8}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={{
                minHeight: LINK_HEIGHT,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                marginRight: -4,
                paddingHorizontal: 4,
              }}
            >
              <Text
                size={13}
                weight={500}
                color={theme.colors.ink2}
                style={{ textDecorationLine: 'underline', textDecorationColor: theme.colors.line2 }}
              >
                {handoffWords(rawLocale).openInT3Code}
              </Text>
              <ExternalLink size={12} color={theme.colors.ink2} />
            </Touchable>
          ) : null}
        </View>
      ) : null}
    </>
  );
}

/**
 * What the builder or reviewer does now, when it keeps no task list: a green dot and its words; a quiet dot for what the
 * step waits for (`live` false).
 */
export function ActivityLine({ text, live = true }: { text: string; live?: boolean }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
      <View style={{ width: 18, alignItems: 'center', paddingTop: 7 }}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: live ? theme.colors.ok : theme.colors.mut,
            ...(live ? { boxShadow: halo(theme) } : null),
          }}
        />
      </View>
      <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }} testID="project-activity">
        {text}
      </Text>
    </View>
  );
}

/** The project's other steps at work beside this one. */
function BesideRows({ view }: { view: ProjectCardView }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const w = projectWorkWords(rawLocale);
  if (!view.beside.length) return null;
  return (
    <View testID="project-beside">
      <Text size={11.5} weight={600} lh={1.4} color={theme.colors.mut}>
        {w.besideHead}
      </Text>
      {view.beside.map((b) => (
        <Row
          key={`beside-${b.line}`}
          testID="project-beside-step"
          spoken={[b.line, b.label, b.time].filter(Boolean).join(', ')}
          mark={<RingMark border="solid" live />}
          text={b.line}
          after={b.label}
          right={b.time}
        />
      ))}
    </View>
  );
}

/**
 * A step's way to done, “● Building › Review › GitHub’s checks › Landing”: where it is now in the live green with a dot,
 * where it has been in the calmer ink, what is still to come muted. Read as one line: “Where this step is: …”.
 */
export function ProjectWay({ way }: { way: readonly ProjectWayItem[] }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const w = projectWorkWords(rawLocale).way;
  return (
    <View
      accessible
      accessibilityLabel={`${w.label}: ${way.map((x) => x.spoken).join(', ')}`}
      testID="project-way"
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 2 }}
    >
      {way.map((x, i) => (
        <View key={x.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {i > 0 ? (
            <Text size={12.5} color={theme.colors.mut} style={{ opacity: 0.6 }}>
              ›
            </Text>
          ) : null}
          {x.state === 'now' ? (
            <View
              style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.ok }}
              testID="project-way-now"
            />
          ) : null}
          <Text
            size={12.5}
            weight={x.state === 'now' ? 600 : 400}
            color={
              x.state === 'now'
                ? theme.colors.okText
                : x.state === 'done'
                  ? theme.colors.ink2
                  : theme.colors.mut
            }
          >
            {x.word}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** At most this many of a long task list show until the person asks for the rest. */
const TASKS_SHOWN = 3;

/**
 * The task list of whoever works on the step, their helpers and GitHub's checks. With `fold`, a list longer than four
 * shows three (from just before the task at work) and “5 more tasks”, which shows them all.
 */
export function ProjectWorkRows({ view, fold = false }: { view: ProjectCardView; fold?: boolean }) {
  const { rawLocale } = useI18n();
  const { tp } = useMobileT();
  const theme = useTheme();
  const w = projectWorkWords(rawLocale);
  const [all, setAll] = useState(false);
  const tasks = view.tasks ?? [];
  const folds = fold && !all && tasks.length > TASKS_SHOWN + 1;
  const from = folds
    ? Math.min(Math.max(0, tasks.findIndex((t) => t.state !== 'done') - 1), tasks.length - TASKS_SHOWN)
    : 0;
  const shown = folds ? tasks.slice(from, from + TASKS_SHOWN) : tasks;
  const more = tasks.length - shown.length;
  return (
    <View>
      {shown.map((t) => (
        <Row
          key={`task-${t.text}`}
          testID={`project-task-${t.state}`}
          spoken={t.spoken}
          mark={<TaskMark state={t.state} />}
          text={t.text}
          strong={t.state === 'now'}
          quiet={t.state === 'done'}
          right={t.state === 'now' ? w.task.now : null}
          rightColor={theme.colors.okText}
        />
      ))}
      {folds && more > 0 ? (
        <Touchable
          onPress={() => setAll(true)}
          feedback="wash"
          accessibilityRole="button"
          accessibilityLabel={tp('screens2.project.moreTasks', more, { count: more })}
          accessibilityState={{ expanded: false }}
          ringRadius={8}
          testID="project-tasks-more"
          style={{ minHeight: 44, justifyContent: 'center', paddingLeft: 26, marginVertical: -6 }}
        >
          <Text size={13} color={theme.colors.mut}>
            {tp('screens2.project.moreTasks', more, { count: more })}
          </Text>
        </Touchable>
      ) : null}
      {view.helpers.map((h) => (
        <Row
          key={`helper-${h.kind}-${h.title}`}
          testID={`project-helper-${h.kind}`}
          spoken={[h.title, h.kind === 'shell' ? w.background : null, h.time].filter(Boolean).join(', ')}
          mark={<RingMark border={h.kind === 'shell' ? 'dashed' : 'dotted'} live={h.kind === 'shell'} />}
          text={h.title}
          after={h.kind === 'shell' ? w.background : null}
          right={h.time}
        />
      ))}
      {view.checks?.map((c) => (
        <Row
          key={`check-${c.name}`}
          testID={`project-check-${c.state}`}
          spoken={`${c.name}, ${c.word}`}
          mark={
            c.state === 'passed' ? (
              <TaskMark state="done" />
            ) : c.state === 'failed' ? (
              <FailedMark />
            ) : (
              <RingMark border="dashed" live />
            )
          }
          text={c.name}
          mono
          quiet={c.state === 'passed'}
          right={c.word}
          rightColor={c.state === 'failed' ? theme.colors.bad : theme.colors.mut}
        />
      ))}
    </View>
  );
}

/** “Next: Time limits for guests”, the step's title in the stronger ink. */
function NextLine({ line, title }: { line: string; title: string | null }) {
  const theme = useTheme();
  const at = title ? line.lastIndexOf(title) : -1;
  if (!title || at < 0) return <>{line}</>;
  return (
    <>
      {line.slice(0, at)}
      <Text size={12.5} weight={500} color={theme.colors.ink2}>
        {title}
      </Text>
      {line.slice(at + title.length)}
    </>
  );
}

/** One line of the list: its mark, its words (and a quieter part after them), and a small word or time at the right. */
function Row({
  mark,
  text,
  after,
  right,
  rightColor,
  strong,
  quiet,
  mono,
  spoken,
  testID,
}: {
  mark: ReactNode;
  text: string;
  after?: string | null;
  right?: string | null;
  rightColor?: string;
  strong?: boolean;
  quiet?: boolean;
  mono?: boolean;
  spoken: string;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      testID={testID}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 3 }}
    >
      <View style={{ width: 18, alignItems: 'center', paddingTop: 2 }}>{mark}</View>
      <Text
        size={mono ? 13 : 14}
        lh={1.4}
        mono={mono}
        weight={strong ? 600 : 400}
        color={strong ? theme.colors.ink : quiet ? theme.colors.mut : theme.colors.ink2}
        style={{ flex: 1, minWidth: 0 }}
      >
        {text}
        {after ? (
          <Text size={14} lh={1.4} color={theme.colors.mut}>
            {` · ${after}`}
          </Text>
        ) : null}
      </Text>
      {right ? (
        <Text size={12} mono color={rightColor ?? theme.colors.mut} style={{ paddingTop: 2 }}>
          {right}
        </Text>
      ) : null}
    </View>
  );
}

/** Done: a filled green check; now: a green ring with a dot and a halo; next: a hollow circle. */
function TaskMark({ state }: { state: 'done' | 'now' | 'next' }) {
  const theme = useTheme();
  if (state === 'done')
    return (
      <View
        style={{
          width: 14,
          height: 14,
          borderRadius: 7,
          backgroundColor: theme.colors.ok,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Check size={9} color={theme.colors.onSolid} strokeWidth={3.5} />
      </View>
    );
  if (state === 'now')
    return (
      <View
        style={{
          width: 14,
          height: 14,
          borderRadius: 7,
          borderWidth: 1.5,
          borderColor: theme.colors.ok,
          boxShadow: halo(theme),
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.ok }} />
      </View>
    );
  return <RingMark border="solid" />;
}

/** A ring: dotted for a helper, dashed green for what runs in the background or a check still running. */
function RingMark({ border, live }: { border: 'solid' | 'dotted' | 'dashed'; live?: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 14,
        height: 14,
        borderRadius: 7,
        borderWidth: 1.5,
        borderStyle: border,
        borderColor: live ? theme.colors.ok : theme.colors.line2,
      }}
    />
  );
}

function FailedMark() {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 14,
        height: 14,
        borderRadius: 7,
        backgroundColor: theme.colors.bad,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <X size={9} color={theme.colors.onSolid} strokeWidth={3.5} />
    </View>
  );
}

/** Live: a green dot with a halo; waiting for the person: an amber diamond; otherwise a quiet dot. */
export function StateMark({ tone }: { tone: ProjectCardView['tone'] }) {
  const theme = useTheme();
  return (
    <View
      testID={`project-mark-${tone}`}
      style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center' }}
    >
      {tone === 'warn' ? (
        <View
          style={{
            width: 10,
            height: 10,
            borderRadius: 2,
            borderWidth: 1.5,
            borderColor: theme.colors.warn,
            transform: [{ rotate: '45deg' }],
          }}
        />
      ) : (
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: tone === 'live' ? theme.colors.ok : theme.colors.mut,
            ...(tone === 'live' ? { boxShadow: halo(theme) } : null),
          }}
        />
      )}
    </View>
  );
}
