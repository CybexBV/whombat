/**
 * A software project's plan on the phone (Whombat docs/decisions/projects.md): the whole project, where the plan screen
 * shows any other plan. The strip on top of the thread says what is happening now and the card in the chat marks the
 * project's start and end; this screen answers what it is for, how far it is, what came out of it and what happened:
 * its title and where it stands, Now (the step at work: its way to done, its task list, helpers and checks), the goal
 * and the person's request, the steps with who builds and reviews them, the results, what happened, and the person's
 * Pause or Carry on beside Open in T3 Code. No due date, no Add a step, no canvas: the project changes its plan itself.
 *
 * The roadmap's Go ahead stays on its waiting step, as on the plan screen (the same start of the step). Buttons and
 * links are at least 44pt (iOS) / 48dp (Android).
 */

import {
  agentWords,
  handoffWords,
  type ProjectPaneResult,
  type ProjectPaneStep,
  type ProjectPlan,
  projectCard,
  projectPane,
  projectPlanWords,
  projectTicks,
} from '@whombat/client';
import { useProjectWorks } from '@whombat/client/react';
import { stepGoesAhead } from '@whombat/core';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { useRole } from '../data/role';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { navigateTo, useAppNavigation, useOpenUrl } from '../navigation/hooks';
import { anchorParam } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { Check, ExternalLink, X } from '../ui/icons';
import { Button, ThemedRefreshControl } from '../ui/primitives';
import {
  ActivityLine,
  ProjectWay,
  ProjectWorkRows,
  StateMark,
  useClock,
  useProjectPress,
} from '../ui/projectCard';
import { useBottomRoom } from '../ui/screenBottom';
import { Touchable } from '../ui/Touchable';

type Theme = ReturnType<typeof useTheme>;

/** A section of the project: a quiet heading over a hairline, as the reference's. */
function Part({ title, children, testID }: { title: string; children: ReactNode; testID: string }) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{ gap: 8, paddingTop: 14, borderTopWidth: 1, borderTopColor: theme.colors.line }}
    >
      <Text
        size={11}
        weight={500}
        mono
        tracking={0.06}
        uppercase
        color={theme.colors.mut}
        accessibilityRole="header"
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

/** A quiet link with its words underlined (Your request, See the change on GitHub): 44dp tall to touch. */
function QuietLink({
  label,
  onPress,
  external = false,
}: {
  label: string;
  onPress: () => void;
  external?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole="link"
      accessibilityLabel={label}
      ringRadius={8}
      style={{
        minHeight: 44,
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        marginVertical: -8,
        marginLeft: -6,
        paddingHorizontal: 6,
      }}
    >
      <Text
        size={13.5}
        weight={500}
        color={theme.colors.ink2}
        style={{ textDecorationLine: 'underline', textDecorationColor: theme.colors.line2 }}
      >
        {external ? label : `${label} ›`}
      </Text>
      {external ? <ExternalLink size={12} color={theme.colors.ink2} /> : null}
    </Touchable>
  );
}

const markColor = (theme: Theme, mark: ProjectPaneStep['mark']) =>
  mark === 'live'
    ? theme.colors.ok
    : mark === 'warn'
      ? theme.colors.warn
      : mark === 'done'
        ? theme.colors.ok
        : mark === 'failed'
          ? theme.colors.bad
          : theme.colors.line2;

const wordColor = (theme: Theme, mark: ProjectPaneStep['mark']) =>
  mark === 'live'
    ? theme.colors.okText
    : mark === 'warn'
      ? theme.colors.warnText
      : mark === 'failed'
        ? theme.colors.bad
        : theme.colors.mut;

/** A step's number in a circle: filled once it landed (a check) or failed (a cross), ringed while at work or to come. */
function StepMark({ step }: { step: ProjectPaneStep }) {
  const theme = useTheme();
  const color = markColor(theme, step.mark);
  const filled = step.mark === 'done' || step.mark === 'failed';
  return (
    <View
      testID={`project-step-mark-${step.mark}`}
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        borderWidth: filled ? 0 : 1.5,
        borderColor: color,
        backgroundColor: filled ? color : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {step.mark === 'done' ? (
        <Check size={12} color={theme.colors.onSolid} strokeWidth={3.2} />
      ) : step.mark === 'failed' ? (
        <X size={12} color={theme.colors.onSolid} strokeWidth={3.2} />
      ) : (
        <Text
          size={11.5}
          weight={600}
          mono
          color={step.mark === 'next' ? theme.colors.mut : wordColor(theme, step.mark)}
        >
          {String(step.n)}
        </Text>
      )}
    </View>
  );
}

function StepRow({
  step,
  goAhead,
}: {
  step: ProjectPaneStep;
  /** The roadmap's Go ahead, on the step the project waits at for the person's word. */
  goAhead: { label: string; busy: boolean; disabled: boolean; onPress: () => void } | null;
}) {
  const theme = useTheme();
  const spoken = [`${step.n}. ${step.title}`, step.word, step.who, step.now, step.repo]
    .filter(Boolean)
    .join('. ');
  return (
    <View testID={`project-step-${step.n}`} style={{ gap: 10, paddingVertical: 6 }}>
      <View accessible accessibilityLabel={spoken} style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ paddingTop: 1 }}>
          <StepMark step={step} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text
            size={14.5}
            weight={step.mark === 'live' || step.mark === 'warn' ? 600 : 500}
            lh={1.3}
            color={step.mark === 'done' ? theme.colors.ink2 : theme.colors.ink}
          >
            {step.title}
          </Text>
          {step.who || step.repo ? (
            <Text size={12.5} lh={1.35} color={theme.colors.mut}>
              {[step.who, step.repo].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          {step.now ? (
            <Text size={12.5} lh={1.35} color={theme.colors.ink2} testID="project-step-now">
              {step.now}
            </Text>
          ) : null}
        </View>
        <Text size={11.5} weight={500} mono color={wordColor(theme, step.mark)} style={{ paddingTop: 2 }}>
          {step.word}
        </Text>
      </View>
      {goAhead ? (
        <View style={{ paddingLeft: 32 }}>
          <Button
            label={goAhead.label}
            busy={goAhead.busy}
            disabled={goAhead.disabled}
            onPress={goAhead.onPress}
            accessibilityHint={step.title}
            style={{ alignSelf: 'flex-start', minWidth: 120 }}
          />
        </View>
      ) : null}
    </View>
  );
}

function ResultRow({ result, numbered }: { result: ProjectPaneResult; numbered: boolean }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const w = projectPlanWords(rawLocale);
  const change = result.change;
  return (
    <View testID={`project-result-${result.n}`} style={{ gap: 4 }}>
      <Text size={14} weight={600} lh={1.3}>
        {numbered ? `${result.n} · ${result.title}` : result.title}
      </Text>
      {result.when ? (
        <Text size={12} mono color={theme.colors.mut}>
          {result.when}
        </Text>
      ) : null}
      {result.summary ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {result.summary}
        </Text>
      ) : null}
      {result.measure ? (
        <Text size={13} mono lh={1.4} color={theme.colors.ink}>
          {result.measure}
        </Text>
      ) : null}
      {result.byHand ? (
        <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
          {result.byHand}
        </Text>
      ) : null}
      {change ? (
        <View style={{ paddingTop: 4 }}>
          <QuietLink label={w.change} onPress={() => openUrl(change)} external />
        </View>
      ) : null}
    </View>
  );
}

export function ProjectPlanScreen({
  plan,
  back,
  onBack,
  refreshing,
  onRefresh,
  onGoAhead,
  busy,
}: {
  plan: ProjectPlan;
  back: string;
  onBack: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  /** Go ahead on the step the project waits at for the person's word: the plan screen's start of that step. */
  onGoAhead: (stepId: string) => void;
  /** The plan screen's press on its way (`stepId:action`). */
  busy: string | null;
}) {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const navigation = useAppNavigation();
  const openUrl = useOpenUrl();
  const { slug, timeZone } = useBurrowBase();
  const owner = useRole().role === 'owner';
  const agent = useTheAgentHere();
  const agentName = agent?.name ?? agentWords(null, rawLocale).name;
  const works = useProjectWorks(slug, plan.conversationId);
  // Its live work as the strip on top of its thread has it, while it runs or is paused.
  const work = works.find((x) => x.planId === plan.id) ?? works.find((x) => x.id === plan.project.id) ?? null;
  const now = useClock(work ? projectTicks(work) : false);
  const press = useProjectPress(slug, plan.conversationId);
  const w = projectPlanWords(rawLocale);
  const pane = projectPane(plan, work, { now, timeZone, agent: agentName, locale: rawLocale });
  const card = work ? projectCard(work, now, rawLocale, agentName) : null;
  const live = pane.live;
  const control = owner && work && card?.control ? card.control : null;
  const t3 = work?.thread?.url ?? null;
  const goAheadLabel = tMobile('data.plan.action.goAhead');
  const planSteps = new Map(plan.steps.map((s) => [s.id, s]));
  const request = pane.request;
  const openRequest = request
    ? () => {
        // The thread it was asked in, at the request when that is one of its replies.
        const root = plan.source?.threadRootId ?? request;
        navigateTo(navigation, {
          name: 'Thread',
          params: { messageId: root, ...(root !== request ? anchorParam(request) : {}) },
        });
      }
    : null;

  return (
    <Screen>
      <BackBar label={back} onPress={onBack} />
      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          gap: 18,
          paddingTop: 4,
          paddingHorizontal: 22,
          paddingBottom: 28 + bottomRoom,
        }}
        refreshControl={<ThemedRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        testID="project-screen"
      >
        <View style={{ gap: 8 }}>
          <Text size={24} weight={700} lh={1.15} tracking={-0.02} accessibilityRole="header">
            {pane.title}
          </Text>
          <View
            accessible
            accessibilityLabel={pane.stateLine}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
          >
            <StateMark tone={pane.tone} />
            <Text size={13} lh={1.35} color={theme.colors.mut} style={{ flex: 1 }} testID="project-state">
              {pane.stateLine}
            </Text>
          </View>
        </View>

        {live ? (
          <Part title={live.stepLine ? `${w.now} · ${live.stepLine}` : w.now} testID="project-now">
            {live.way ? <ProjectWay way={live.way} /> : null}
            {live.waiting ? (
              <Text
                size={13.5}
                lh={1.4}
                color={live.tone === 'warn' ? theme.colors.warnText : theme.colors.ink2}
                testID="project-waiting"
              >
                {live.waiting}
              </Text>
            ) : null}
            {live.tasks || live.helpers.length || live.checks ? (
              <ProjectWorkRows view={live} fold />
            ) : live.headline && live.headline !== live.waiting ? (
              <ActivityLine
                live={live.tone === 'live'}
                text={
                  live.ago && live.activity === live.headline
                    ? `${live.headline} · ${live.ago}`
                    : live.headline
                }
              />
            ) : null}
          </Part>
        ) : null}

        {pane.goal || openRequest ? (
          <Part title={w.goal} testID="project-goal">
            {pane.goal ? (
              <Text size={14} lh={1.45} color={theme.colors.ink2}>
                {pane.goal}
              </Text>
            ) : null}
            {openRequest ? <QuietLink label={w.request} onPress={openRequest} /> : null}
          </Part>
        ) : null}

        {pane.steps.length ? (
          <Part title={`${w.stepsHead} · ${pane.steps.length}`} testID="project-steps">
            {pane.steps.map((s) => {
              const planStep = planSteps.get(s.stepId);
              const waits = planStep ? stepGoesAhead(planStep) : false;
              return (
                <StepRow
                  key={s.stepId}
                  step={s}
                  goAhead={
                    waits
                      ? {
                          label: goAheadLabel,
                          busy: busy === `${s.stepId}:retry`,
                          disabled: busy !== null,
                          onPress: () => onGoAhead(s.stepId),
                        }
                      : null
                  }
                />
              );
            })}
          </Part>
        ) : null}

        <Part title={w.results} testID="project-results">
          {pane.results.length ? (
            pane.results.map((r) => <ResultRow key={r.n} result={r} numbered={pane.steps.length > 1} />)
          ) : (
            <Text size={13.5} lh={1.45} color={theme.colors.mut} testID="project-results-empty">
              {w.resultsEmpty}
            </Text>
          )}
        </Part>

        {pane.history.length ? (
          <Part title={w.history} testID="project-history">
            {pane.history.map((e, i) => (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: the history is the record's, newest first, never reordered
                key={i}
                accessible
                accessibilityLabel={`${e.when}, ${e.text}`}
                style={{ flexDirection: 'row', gap: 10 }}
              >
                <Text
                  size={12}
                  mono
                  lh={1.6}
                  color={theme.colors.mut}
                  style={{ minWidth: 44, maxWidth: '40%' }}
                >
                  {e.when}
                </Text>
                <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1, minWidth: 0 }}>
                  {e.text}
                </Text>
              </View>
            ))}
          </Part>
        ) : null}

        <Text size={13} lh={1.45} color={theme.colors.mut} testID="project-tell">
          {pane.tell}
        </Text>

        {control || t3 ? (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {control && work ? (
              <Button
                label={control.label}
                variant="secondary"
                busy={press.pressing === work.id}
                onPress={() => press.press(work, control.action)}
                accessibilityHint={pane.title}
                style={{ flex: 1 }}
              />
            ) : null}
            {t3 ? (
              <Button
                label={`${handoffWords(rawLocale).openInT3Code} ↗`}
                variant="secondary"
                onPress={() => openUrl(t3)}
                accessibilityLabel={handoffWords(rawLocale).openInT3Code}
                style={{ flex: 1 }}
              />
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
