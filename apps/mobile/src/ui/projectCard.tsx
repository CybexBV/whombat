/**
 * A software project Whombat runs from this thread (Whombat docs/decisions/projects.md), on the phone: pinned under the
 * thread's header, so the chat with the assistant runs from its last message straight into the reply box. Folded it is
 * one line, what is being done now; tapped it opens in place with the task list of whoever works on the step, their
 * helpers, GitHub's checks while the step waits for them, what comes next and All steps (the plan). It folds itself
 * when the keyboard comes up, and stays as the person left it for the rest of the app's session.
 *
 * Its one button is the person's: Pause while it runs, Carry on (or Try again) while it is paused; the project's threads
 * stay Whombat's to drive. A project paused for more than a day is one slim line until the person taps it. The head, the
 * button, Open in T3 Code and All steps are at least 44pt (iOS) / 48dp (Android).
 */
import {
  handoffMinutes,
  handoffWords,
  type ProjectCardView,
  problemText,
  projectCard,
  projectTicks,
  projectWorkWords,
} from '@whombat/client';
import { useProjectControl } from '@whombat/client/react';
import type { ProjectWork } from '@whombat/core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Keyboard, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useI18n } from '../i18n';
import { useOpenUrl } from '../navigation/hooks';
import { showFailure, showNotThrough } from '../screens/feedback';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from './glanceColors';
import { Check, ChevronDown, ChevronUp, ExternalLink, X } from './icons';
import { makerDotColor } from './jobControls';
import { Button } from './primitives';
import { Touchable } from './Touchable';

type Theme = ReturnType<typeof useTheme>;

function useClock(on: boolean): number {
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

/** Whether its open part has anything to show beyond the head: what `WorkBody` draws. */
const hasBody = (view: ProjectCardView, planId: string | null) =>
  !!(
    (view.thread && !view.checks) ||
    view.tasks ||
    view.helpers.length ||
    view.checks ||
    (view.tone === 'live' && view.activity) ||
    view.waited ||
    view.beside.length ||
    view.waiting ||
    view.after ||
    view.next ||
    planId
  );

/** A link in the open part: drawn as small as the reference's, touched over 48dp by its `hitSlop`. */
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
  /** Opens the project's plan (every step). */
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
  // A long pause shows as one slim line until the person taps it; then the card is as it always was.
  const [unfolded, setUnfolded] = useState(false);
  const warn = view.tone === 'warn';
  const live = view.tone === 'live';
  const planId = onOpenPlan ? view.planId : null;
  const body = hasBody(view, planId);
  // Open, the head says which step it is and how long it has been worked on; with GitHub's checks running, or folded,
  // what is being done now.
  const stepHead = open && !view.checks;
  const top = stepHead
    ? [view.stepLine, view.stepTitle ?? (view.stepLine ? null : view.title)].filter(Boolean).join(' · ')
    : view.headline;
  const under = stepHead
    ? [view.label, view.since !== null ? handoffMinutes(view.since, now) : view.waitTime]
        .filter(Boolean)
        .join(' · ')
    : view.sub;
  const words = projectWorkWords(rawLocale);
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
          onPress={() => {
            setUnfolded(true);
            setOpen(true);
          }}
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          accessibilityLabel={[view.title, view.pausedLine].filter(Boolean).join('. ')}
          accessibilityHint={words.show}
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
          <ChevronDown size={16} color={theme.colors.mut} />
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
            onPress={() => setOpen(!open)}
            disabled={!body}
            feedback="wash"
            accessibilityRole="button"
            accessibilityState={body ? { expanded: open } : undefined}
            accessibilityLabel={[view.spoken, view.headline].join('. ')}
            accessibilityHint={body ? (open ? words.hide : words.show) : undefined}
            ringRadius={13}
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
        {open && body ? (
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
            <WorkBody view={view} work={work} live={live} planId={planId} onOpenPlan={onOpenPlan} />
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

function WorkBody({
  view,
  work,
  live,
  planId,
  onOpenPlan,
}: {
  view: ProjectCardView;
  work: ProjectWork;
  live: boolean;
  planId: string | null;
  onOpenPlan?: (planId: string) => void;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const w = projectWorkWords(rawLocale);
  const thread = view.thread;
  return (
    <>
      {thread && !view.checks ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            minHeight: thread.url ? LINK_HEIGHT : 22,
          }}
        >
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: makerDotColor(thread.maker, theme.name, theme.colors.mut),
            }}
          />
          <Text size={13} weight={600} color={theme.colors.ink}>
            {thread.role}
          </Text>
          <Text size={13} color={theme.colors.mut} numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
            {thread.model ?? ''}
          </Text>
          {thread.url ? (
            <Touchable
              onPress={() => openUrl(thread.url as string)}
              feedback="wash"
              accessibilityRole="link"
              accessibilityLabel={handoffWords(rawLocale).openInT3Code}
              ringRadius={8}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={{
                minHeight: 32,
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

      {view.tasks || view.helpers.length || view.checks ? (
        <View>
          {view.tasks?.map((t) => (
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
      ) : live && view.activity ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ width: 18, alignItems: 'center', paddingTop: 7 }}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: theme.colors.ok,
                boxShadow: halo(theme),
              }}
            />
          </View>
          <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }} testID="project-activity">
            {view.ago ? `${view.activity} · ${view.ago}` : view.activity}
          </Text>
        </View>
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

      {view.beside.length ? (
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
      ) : null}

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

      {view.after ? (
        <Text size={12.5} lh={1.45} color={theme.colors.mut}>
          {view.after}
        </Text>
      ) : null}

      {view.next || planId ? (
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
          {planId && onOpenPlan ? (
            <Touchable
              onPress={() => onOpenPlan(planId)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityLabel={w.allSteps}
              ringRadius={8}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={{
                minHeight: 32,
                flexDirection: 'row',
                alignItems: 'center',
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
                {`${w.allSteps} ›`}
              </Text>
            </Touchable>
          ) : null}
        </View>
      ) : null}
    </>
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
function StateMark({ tone }: { tone: ProjectCardView['tone'] }) {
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
