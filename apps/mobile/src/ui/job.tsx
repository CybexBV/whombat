/**
 * A job handed to T3 Code on the phone (docs/app/decisions/job-view.md): one cohesive live card at the thread's end
 * combining T3 Code's mark, status header, model switcher, ticking clock, Open link (prominent solid button when a
 * permission waits in T3 Code), live commentary + project/branch/finish-line pills, active helpers, plan approval bar,
 * full question answering (1-tap single-select, multi-select, free-text, multi-question), plan, live pre-PR edited
 * files, PR changes, checks, queued follow-ups (Send now / Edit / Cancel), remote live Activity drawer, inline Message
 * composer (Send now / Send next / Restart), and quiet footer with Stop confirmation. Every touch target is at least
 * 44pt (iOS) / 48dp (Android).
 */
import {
  currentStep,
  delegationAiChoice,
  delegationAiWords,
  handoffLine,
  handoffMinutes,
  handoffWords,
  jobAnswer,
  jobCanMessage,
  jobCanStop,
  jobChanges,
  jobChecks,
  jobFinishLabel,
  jobHelpers,
  jobMaker,
  jobModelShort,
  jobPlan,
  jobPlanWait,
  jobPullRequest,
  jobQuestions,
  jobQueue,
  jobReceipt,
  jobTouchedFiles,
  jobWords,
  shortModelLabel,
  T3_CODE_NAME,
} from '@whombat/client';
import { queryHook, useJobActions } from '@whombat/client/react';
import { api, HANDOFF_COUNCIL_STEP, type Handoff } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import { Alert, Image, View } from 'react-native';
import { jobParts, jobToasts, PHONE_FILES } from '../data/job';
import { showToast } from '../data/toast';
import { useI18n } from '../i18n';
import { useOpenUrl } from '../navigation/hooks';
import { DelegationAiSheet } from '../screens/DelegationAiSheet';
import { showFailure, showNotThrough } from '../screens/feedback';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CouncilFaces } from './councilFaces';
import { T3Tile } from './handoff';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  GitBranch,
  GitPullRequest,
  MessageSquare,
  Sparkles,
  Square,
  X,
} from './icons';
import {
  ActivityPart,
  HelpersPart,
  JobKicker as Kicker,
  MessageField,
  makerDotColor,
  JOB_PAD as PAD,
  PlanWaitPart,
  QuestionPart,
  QueuePart,
  JOB_TARGET as TARGET,
} from './jobControls';
import { RichText } from './rich';
import { Touchable } from './Touchable';
import { hitSlopFor } from './touchTarget';

const useDelegationModels = queryHook(api.delegations.models);

/**
 * A toast while the app is open when a job starts to need the person's OK, is done or failed; never for a stage, a step
 * or a check. Pushes stay the assistant's own messages (job-view.md).
 */
export function useJobToasts(handoffs: readonly Handoff[]): void {
  const { rawLocale } = useI18n();
  const seen = useRef(new Map<string, Handoff>());
  const first = useRef(true);
  useEffect(() => {
    for (const t of jobToasts(seen.current, handoffs, null, first.current, rawLocale)) showToast(t.text);
    if (handoffs.length) first.current = false;
  }, [handoffs, rawLocale]);
}

const live = (h: Handoff) =>
  h.state === 'working' || h.state === 'finishing' || h.state === 'asked' || h.state === 'needs_ok';

function cleanJobTitle(title: string, agentName?: string): string {
  const trimmed = title.trim();
  if (agentName?.trim()) {
    const escaped = agentName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const own = new RegExp(`^${escaped}\\s*[-–—:]\\s*`, 'i');
    if (own.test(trimmed)) return trimmed.replace(own, '').trim() || trimmed;
  }
  const generic = /^[A-Za-z0-9_ ]{2,24}\s+[-–—]\s+/;
  return generic.test(trimmed) ? trimmed.replace(generic, '').trim() || trimmed : trimmed;
}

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

/** The unified live card (or receipt card) at the thread's end; nothing when the box gave none. */
export function JobPanel({
  slug,
  conversationId,
  handoff,
  agentName = 'the agent',
}: {
  slug: string;
  conversationId: string;
  handoff: Handoff;
  agentName?: string;
}) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const delegationAiWordsHere = delegationAiWords(rawLocale);
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const parts = jobParts(handoff);
  const line = handoffLine(handoff, agentName, rawLocale);
  const step = currentStep(handoff);
  const ended = handoff.state === 'ended';
  const doing = handoff.state === 'working' || handoff.state === 'finishing';
  const council = doing && !!step && !step.done && step.text.trim().toLowerCase() === HANDOFF_COUNCIL_STEP;
  const planWait = jobPlanWait(handoff);
  const warn = line.tone === 'warn' || planWait;
  const canMessage = jobCanMessage(handoff);
  const canStop = jobCanStop(handoff);
  const modelShort = jobModelShort(handoff);
  const maker = jobMaker(handoff.program);
  const finishLabel = jobFinishLabel(handoff, rawLocale);
  const receipt = jobReceipt(handoff, rawLocale);
  const touched = jobTouchedFiles(handoff, PHONE_FILES, rawLocale);
  const now = useClock(line.clockFrom !== null || (handoff.helpers ?? []).some((h) => h.state === 'working'));

  const [activityOpen, setActivityOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<'steer' | 'queue' | 'restart'>('steer');
  const [touchedOpen, setTouchedOpen] = useState(false);
  const [modelSheet, setModelSheet] = useState<{ open: boolean; opening: number }>({
    open: false,
    opening: 0,
  });

  const { stop, configure } = useJobActions(slug, conversationId);
  const modelsQuery = useDelegationModels(
    { params: { burrow: slug } },
    { enabled: modelSheet.open, retry: false, staleTime: 60_000 },
  );

  if (!parts.length && ended) return null;

  const titleText = cleanJobTitle(handoff.title, agentName);
  const statusLine = handoff.said
    ? handoff.said
    : step
      ? step.text
      : handoff.state === 'checks'
        ? line.title
        : handoff.state === 'asked' || handoff.state === 'needs_ok'
          ? null
          : line.title;
  const showSummary =
    !ended && (!!statusLine || !!handoff.project || !!handoff.branch || !!finishLabel || !!touched);
  const activityCount = handoff.itemCount ?? handoff.steps.length;
  const showFooter = !ended || handoff.steps.length > 0;
  const dotColor = ended
    ? handoff.outcome === 'failed'
      ? theme.colors.bad
      : handoff.outcome === 'completed'
        ? theme.colors.ok
        : theme.colors.mut
    : warn
      ? theme.status.waiting
      : theme.status.working;

  const confirmStop = () => {
    Alert.alert(jobWordsHere.stop.title, jobWordsHere.stop.body, [
      { text: jobWordsHere.stop.keep, style: 'cancel' },
      {
        text: jobWordsHere.stop.confirm,
        style: 'destructive',
        onPress: () => {
          void stop
            .mutateAsync({ handoffId: handoff.id })
            .then((r) =>
              r.status === 'ok'
                ? showToast(jobWordsHere.stop.done)
                : showNotThrough(r, jobWordsHere.stop.failed, rawLocale),
            )
            .catch(() => showFailure(jobWordsHere.stop.failed, rawLocale));
        },
      },
    ]);
  };

  const openComposer = (mode: 'steer' | 'queue' | 'restart' = 'steer') => {
    setComposerMode(mode);
    setComposerOpen(true);
  };

  const questions = jobQuestions(handoff);
  const helpers = !ended ? jobHelpers(handoff, now, rawLocale) : null;
  const queue = !ended ? jobQueue(handoff) : null;

  return (
    <View
      style={{
        marginHorizontal: 12,
        marginTop: 8,
        borderWidth: 1,
        borderColor: warn ? theme.colors.warn : theme.colors.line,
        borderRadius: 14,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
      testID={`job-panel-${handoff.state}`}
    >
      {/* Unified header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          paddingLeft: 12,
          paddingRight: handoff.url ? 6 : 12,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.line,
        }}
      >
        {ended ? (
          <T3Tile size={18} />
        ) : council ? (
          <CouncilFaces size={18} overlap={9} ring={theme.colors.sf} />
        ) : (
          <T3Tile size={26} live={line.live} warn={warn} />
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor }} />
            <Text
              size={14}
              weight={600}
              color={warn ? theme.colors.warnText : theme.colors.ink}
              numberOfLines={1}
              style={{ flexShrink: 1 }}
            >
              {council
                ? (step?.text ?? HANDOFF_COUNCIL_STEP)
                : ended && receipt
                  ? `${T3_CODE_NAME} · ${receipt.title}`
                  : `${T3_CODE_NAME} · ${titleText}`}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {modelShort ? (
              <Touchable
                onPress={
                  canMessage
                    ? () => setModelSheet((s) => ({ open: true, opening: s.opening + 1 }))
                    : undefined
                }
                disabled={!canMessage}
                feedback="fade"
                accessibilityRole={canMessage ? 'button' : 'text'}
                accessibilityLabel={canMessage ? jobWordsHere.model.switch : modelShort}
                // The pill is about 19dp tall in the mock: its touch area reaches 44 without changing its look.
                hitSlop={{ top: 13, bottom: 13, left: 6, right: 6 }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.sf2,
                }}
              >
                {maker ? (
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: makerDotColor(maker, theme.name, theme.colors.mut),
                    }}
                  />
                ) : null}
                <Text size={11.5} mono color={theme.colors.ink2}>
                  {modelShort}
                </Text>
              </Touchable>
            ) : null}
            {line.clockFrom !== null ? (
              <Text size={11.5} mono color={theme.colors.mut}>
                {handoffMinutes(line.clockFrom, now)}
              </Text>
            ) : null}
          </View>
        </View>
        {handoff.url ? (
          <Touchable
            onPress={() => openUrl(handoff.url as string)}
            feedback="wash"
            accessibilityRole="link"
            accessibilityLabel={handoffWords(rawLocale).openInT3Code}
            ringRadius={9}
            style={{
              minWidth: TARGET,
              minHeight: TARGET,
              paddingHorizontal: handoff.state === 'needs_ok' ? 10 : 0,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                height: 34,
                paddingHorizontal: handoff.state === 'needs_ok' ? 10 : 8,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: handoff.state === 'needs_ok' ? theme.colors.btn : theme.colors.line2,
                backgroundColor: handoff.state === 'needs_ok' ? theme.colors.btn : theme.colors.bg,
              }}
            >
              {handoff.state === 'needs_ok' ? (
                <Text size={12.5} weight={600} color={theme.colors.btnfg}>
                  {jobWordsHere.openShort}
                </Text>
              ) : null}
              <ExternalLink
                size={14}
                color={handoff.state === 'needs_ok' ? theme.colors.btnfg : theme.colors.ink}
              />
            </View>
          </Touchable>
        ) : null}
      </View>

      {/* Permission banner (approved in T3 Code only) */}
      {handoff.state === 'needs_ok' && line.now ? (
        <View style={[PAD, { borderBottomWidth: 1, borderBottomColor: theme.colors.line, gap: 4 }]}>
          <Text size={13} weight={600} color={theme.colors.warnText}>
            {line.title}
          </Text>
          <Text size={12.5} mono color={theme.colors.ink}>
            {line.now}
          </Text>
        </View>
      ) : null}

      {/* Live commentary + context pills */}
      {showSummary ? (
        <View style={[PAD, { gap: 8 }]}>
          {statusLine ? (
            <Text size={14} color={theme.colors.ink}>
              {statusLine}
            </Text>
          ) : null}
          {handoff.project || handoff.branch || finishLabel || touched ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {handoff.project ? <ContextPill label={handoff.project} /> : null}
              {handoff.branch ? <ContextPill label={handoff.branch} mono icon="branch" /> : null}
              {finishLabel ? <ContextPill label={finishLabel} accent /> : null}
              {touched ? (
                <Touchable
                  onPress={() => setTouchedOpen((o) => !o)}
                  feedback="fade"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: touchedOpen }}
                  hitSlop={hitSlopFor(28)}
                  style={{
                    minHeight: 28,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    paddingHorizontal: 9,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: theme.colors.line2,
                    backgroundColor: theme.colors.bg,
                  }}
                >
                  <FileText size={11} color={theme.colors.ink2} />
                  <Text size={12} color={theme.colors.ink2}>
                    {touched.summary}
                  </Text>
                  {touched.additions !== null ? (
                    <Text size={11.5} mono color={theme.colors.okText}>
                      +{touched.additions}
                    </Text>
                  ) : null}
                  {touched.deletions !== null ? (
                    <Text size={11.5} mono color={theme.colors.bad}>
                      −{touched.deletions}
                    </Text>
                  ) : null}
                </Touchable>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {touched && touchedOpen ? (
        <Section>
          <Kicker title={jobWordsHere.touched.title} count={touched.summary} />
          <View style={{ gap: 4, marginTop: 8 }}>
            {touched.files.map((f) => (
              <View key={f.path} style={{ flexDirection: 'row', gap: 8 }}>
                <Text size={12} mono color={theme.colors.ink} numberOfLines={1} style={{ flex: 1 }}>
                  {f.name}
                </Text>
                {f.plus ? (
                  <Text size={12} mono color={theme.colors.okText}>
                    {f.plus}
                  </Text>
                ) : null}
                {f.minus ? (
                  <Text size={12} mono color={theme.colors.bad}>
                    {f.minus}
                  </Text>
                ) : null}
                {!f.plus && !f.minus && f.edits > 1 ? (
                  <Text size={12} mono color={theme.colors.mut}>
                    ×{f.edits}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
          {touched.more ? (
            <Text size={12.5} color={theme.colors.mut} style={{ marginTop: 6 }}>
              {touched.more}
            </Text>
          ) : null}
        </Section>
      ) : null}

      {receipt ? (
        <Section>
          <Receipt handoff={handoff} />
        </Section>
      ) : null}

      {helpers ? (
        <Section>
          <HelpersPart helpers={helpers} />
        </Section>
      ) : null}

      {planWait && !ended ? (
        <Section>
          <PlanWaitPart
            slug={slug}
            conversationId={conversationId}
            handoffId={handoff.id}
            onRequestChanges={() => openComposer('steer')}
          />
        </Section>
      ) : null}

      {questions ? (
        <Section>
          <QuestionPart
            slug={slug}
            conversationId={conversationId}
            handoffId={questions.handoffId}
            requestId={questions.requestId}
            questions={questions.items}
          />
        </Section>
      ) : null}

      {jobPlan(handoff, rawLocale) ? (
        <Section>
          <PlanPart key={`${handoff.id}:${live(handoff)}`} handoff={handoff} />
        </Section>
      ) : null}

      {jobPullRequest(handoff, rawLocale) ? (
        <Section noPad>
          <PullRequest handoff={handoff} />
        </Section>
      ) : null}

      {jobChanges(handoff, PHONE_FILES, rawLocale) ? (
        <Section noPad>
          <Changes handoff={handoff} />
        </Section>
      ) : null}

      {jobChecks(handoff, rawLocale) ? (
        <Section noPad>
          <Checks handoff={handoff} />
        </Section>
      ) : null}

      {queue ? (
        <Section>
          <QueuePart
            key={handoff.id}
            slug={slug}
            conversationId={conversationId}
            handoffId={handoff.id}
            items={queue}
          />
        </Section>
      ) : null}

      {activityOpen ? (
        <Section>
          <ActivityPart slug={slug} conversationId={conversationId} handoff={handoff} />
        </Section>
      ) : null}

      {canMessage && composerOpen ? (
        <Section noPad>
          <MessageField
            slug={slug}
            conversationId={conversationId}
            handoffId={handoff.id}
            mode={composerMode}
            onModeChange={setComposerMode}
            onClose={() => setComposerOpen(false)}
          />
        </Section>
      ) : null}

      {/* Quiet card footer */}
      {showFooter ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            paddingHorizontal: 6,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <Touchable
              onPress={() => setActivityOpen((o) => !o)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityState={{ expanded: activityOpen }}
              accessibilityLabel={
                activityCount > 0
                  ? jobWordsHere.activity.showCount(activityCount)
                  : jobWordsHere.activity.show
              }
              style={{
                minHeight: TARGET,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
              }}
            >
              <Activity size={14} color={activityOpen ? theme.colors.ink : theme.colors.ink2} />
              <Text
                size={13}
                weight={activityOpen ? 600 : 500}
                color={activityOpen ? theme.colors.ink : theme.colors.ink2}
              >
                {activityCount > 0
                  ? jobWordsHere.activity.showCount(activityCount)
                  : jobWordsHere.activity.show}
              </Text>
            </Touchable>
            {canMessage ? (
              <Touchable
                onPress={() => (composerOpen ? setComposerOpen(false) : openComposer('steer'))}
                feedback="wash"
                accessibilityRole="button"
                accessibilityState={{ expanded: composerOpen }}
                accessibilityLabel={jobWordsHere.message.open}
                style={{
                  minHeight: TARGET,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 10,
                }}
              >
                <MessageSquare size={14} color={composerOpen ? theme.colors.ink : theme.colors.ink2} />
                <Text
                  size={13}
                  weight={composerOpen ? 600 : 500}
                  color={composerOpen ? theme.colors.ink : theme.colors.ink2}
                >
                  {jobWordsHere.message.short}
                </Text>
              </Touchable>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            {canMessage ? (
              <Touchable
                onPress={() => setModelSheet((s) => ({ open: true, opening: s.opening + 1 }))}
                feedback="wash"
                accessibilityRole="button"
                accessibilityLabel={jobWordsHere.model.switch}
                style={{
                  minWidth: TARGET,
                  minHeight: TARGET,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Sparkles size={15} color={theme.colors.mut} />
              </Touchable>
            ) : null}
            {canStop ? (
              <Touchable
                onPress={confirmStop}
                disabled={stop.isPending}
                feedback="wash"
                accessibilityRole="button"
                accessibilityLabel={jobWordsHere.stop.button}
                style={{
                  minHeight: TARGET,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 10,
                }}
              >
                <Square size={12} color={theme.colors.bad} />
                <Text size={13} weight={500} color={theme.colors.bad}>
                  {jobWordsHere.stop.button}
                </Text>
              </Touchable>
            ) : null}
          </View>
        </View>
      ) : null}

      <DelegationAiSheet
        visible={modelSheet.open}
        opening={modelSheet.opening}
        title={jobWordsHere.model.title}
        subtitle={handoff.program}
        first={delegationAiWordsHere.t3Default}
        current={null}
        models={modelsQuery.data}
        error={modelsQuery.error}
        onClose={() => setModelSheet((s) => ({ ...s, open: false }))}
        onDone={(draft, options) => {
          setModelSheet((s) => ({ ...s, open: false }));
          const choice = delegationAiChoice(draft, options);
          if (!choice) return;
          void configure
            .mutateAsync({ handoffId: handoff.id, ai: choice })
            .then((r) =>
              r.status === 'ok'
                ? showToast(jobWordsHere.model.switched(shortModelLabel(choice.model) ?? choice.model))
                : showNotThrough(r, jobWordsHere.model.failed, rawLocale),
            )
            .catch(() => showFailure(jobWordsHere.model.failed, rawLocale));
        }}
      />
    </View>
  );
}

function Section({ children, noPad = false }: { children: React.ReactNode; noPad?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[{ borderTopWidth: 1, borderTopColor: theme.colors.line }, noPad ? undefined : PAD]}>
      {children}
    </View>
  );
}

function ContextPill({
  label,
  mono = false,
  accent = false,
  icon,
}: {
  label: string;
  mono?: boolean;
  accent?: boolean;
  icon?: 'branch';
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        minHeight: 24,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: accent ? theme.colors.brand : theme.colors.line,
        backgroundColor: theme.colors.bg,
      }}
    >
      {icon === 'branch' ? <GitBranch size={11} color={theme.colors.mut} /> : null}
      <Text size={11.5} mono={mono} color={accent ? theme.colors.brand : theme.colors.ink2}>
        {label}
      </Text>
    </View>
  );
}

function PlanPart({ handoff }: { handoff: Handoff }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const plan = jobPlan(handoff, rawLocale);
  const [open, setOpen] = useState(plan?.open ?? false);
  if (!plan) return null;
  return (
    <View>
      <Touchable
        onPress={() => setOpen((o) => !o)}
        feedback="fade"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${jobWordsHere.plan.title}, ${plan.count}`}
        style={{ minHeight: TARGET - 12, flexDirection: 'row', alignItems: 'center' }}
      >
        <Kicker title={jobWordsHere.plan.title} count={plan.count} />
        <View style={{ marginLeft: 'auto' }}>
          {open ? (
            <ChevronUp size={16} color={theme.colors.mut} />
          ) : (
            <ChevronDown size={16} color={theme.colors.mut} />
          )}
        </View>
      </Touchable>
      {open ? (
        <View style={{ gap: 7, marginTop: 4 }}>
          {plan.rows.map((r) => (
            <View
              key={r.text}
              style={{ flexDirection: 'row', gap: 9 }}
              accessible
              accessibilityLabel={r.spoken}
            >
              <View
                style={{
                  width: 15,
                  height: 15,
                  marginTop: 2,
                  borderRadius: 4,
                  borderWidth: 1.5,
                  borderColor: r.state === 'next' ? theme.colors.line2 : theme.colors.progress,
                  backgroundColor: r.state === 'done' ? theme.colors.progress : 'transparent',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {r.state === 'done' ? <Check size={10} color={theme.colors.sf} strokeWidth={3} /> : null}
                {r.state === 'now' ? (
                  <View
                    style={{ width: 7, height: 7, borderRadius: 2, backgroundColor: theme.colors.progress }}
                  />
                ) : null}
              </View>
              <Text
                size={14}
                weight={r.state === 'now' ? 600 : 400}
                color={r.state === 'done' ? theme.colors.mut : theme.colors.ink}
                style={{ flex: 1 }}
              >
                {r.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function LinkButton({ label, url }: { label: string; url: string }) {
  const theme = useTheme();
  const openUrl = useOpenUrl();
  return (
    <Touchable
      onPress={() => openUrl(url)}
      feedback="wash"
      accessibilityRole="link"
      accessibilityLabel={label}
      ringRadius={theme.radii.button}
      style={{
        minHeight: TARGET,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        alignSelf: 'flex-start',
      }}
    >
      <GitPullRequest size={14} color={theme.colors.ink2} strokeWidth={2} />
      <Text size={14} weight={500} color={theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/** Its pull request and whether it is merged, one tap to open it. */
function PullRequest({ handoff }: { handoff: Handoff }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const pr = jobPullRequest(handoff, rawLocale);
  if (!pr) return null;
  return (
    <Touchable
      onPress={() => openUrl(pr.url)}
      feedback="wash"
      accessibilityRole="link"
      accessibilityLabel={pr.spoken}
      style={{ ...PAD, minHeight: TARGET, flexDirection: 'row', alignItems: 'center', gap: 8 }}
      testID={`job-pull-request-${pr.state}`}
    >
      <Kicker title={jobWordsHere.pullRequest.title} />
      <GitPullRequest size={14} color={theme.colors.ink2} strokeWidth={2} />
      <Text size={13} color={theme.colors.ink2} numberOfLines={1} style={{ flexShrink: 1 }}>
        {pr.text}
      </Text>
    </Touchable>
  );
}

function Changes({ handoff }: { handoff: Handoff }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const changes = jobChanges(handoff, PHONE_FILES, rawLocale);
  if (!changes) return null;
  return (
    <View style={[PAD, { paddingBottom: changes.url ? 2 : 12 }]}>
      <Kicker title={jobWordsHere.changes.title} count={changes.summary} />
      {changes.title ? (
        <Text size={14} color={theme.colors.ink} style={{ marginTop: 6 }}>
          {changes.title}
        </Text>
      ) : null}
      <View style={{ gap: 3, marginTop: 8 }}>
        {changes.files.map((f) => (
          <View
            key={f.path}
            style={{ flexDirection: 'row', gap: 8 }}
            accessible
            accessibilityLabel={f.spoken}
          >
            <Text size={12} mono color={theme.colors.ink} numberOfLines={1} style={{ flex: 1 }}>
              {f.name}
            </Text>
            <Text size={12} mono color={theme.colors.okText}>
              {f.plus}
            </Text>
            <Text size={12} mono color={theme.colors.bad}>
              {f.minus}
            </Text>
          </View>
        ))}
      </View>
      {changes.more ? (
        <Text size={12.5} color={theme.colors.mut} style={{ marginTop: 6 }}>
          {changes.more}
        </Text>
      ) : null}
      {changes.url ? <LinkButton label={jobWordsHere.changes.open} url={changes.url} /> : null}
    </View>
  );
}

function Checks({ handoff }: { handoff: Handoff }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const checks = jobChecks(handoff, rawLocale);
  if (!checks) return null;
  const tone = (t: string) =>
    t === 'ok'
      ? theme.colors.ok
      : t === 'bad'
        ? theme.colors.bad
        : t === 'live'
          ? theme.status.working
          : theme.colors.line2;
  return (
    <View style={PAD}>
      <Kicker title={jobWordsHere.checks.title} count={checks.count} />
      {checks.failure ? (
        <Text
          size={14}
          weight={600}
          color={theme.colors.warnText}
          style={{ marginTop: 6 }}
          accessibilityLiveRegion="polite"
        >
          {checks.failure}
        </Text>
      ) : null}
      <View style={{ marginTop: 4 }}>
        {checks.rows.map((c) => {
          const url = c.url;
          return (
            <Touchable
              key={c.name}
              onPress={url ? () => openUrl(url) : undefined}
              disabled={!url}
              feedback="fade"
              accessibilityRole={url ? 'link' : 'text'}
              accessibilityLabel={`${c.name}, ${c.word}`}
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9 }}
            >
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone(c.tone) }} />
              <Text size={14} color={theme.colors.ink} numberOfLines={1} style={{ flex: 1 }}>
                {c.name}
              </Text>
              <Text size={13} color={c.tone === 'bad' ? theme.colors.bad : theme.colors.mut}>
                {c.word}
              </Text>
            </Touchable>
          );
        })}
      </View>
    </View>
  );
}

function Receipt({ handoff }: { handoff: Handoff }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const r = jobReceipt(handoff, rawLocale);
  if (!r) return null;
  const mark =
    r.tone === 'bad' ? theme.colors.bad : r.tone === 'quiet' ? theme.colors.mut : theme.colors.progress;
  return (
    <View testID="job-receipt">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: 11,
            backgroundColor: mark,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {r.tone === 'bad' ? (
            <X size={12} color={theme.colors.sf} strokeWidth={3} />
          ) : (
            <Check size={12} color={theme.colors.sf} strokeWidth={3} />
          )}
        </View>
        <Text size={16} weight={600} color={theme.colors.ink} accessibilityRole="header">
          {r.title}
        </Text>
      </View>
      {r.summary ? (
        <Text size={14.5} color={theme.colors.ink} style={{ marginTop: 6 }}>
          {r.summary}
        </Text>
      ) : null}
      <View style={{ gap: 4, marginTop: 8 }}>
        {r.lines.map((l) => {
          const color =
            l.tone === 'ok' ? theme.colors.okText : l.tone === 'bad' ? theme.colors.bad : theme.colors.ink2;
          const url = l.url;
          return url ? (
            <Touchable
              key={l.key}
              onPress={() => openUrl(url)}
              feedback="fade"
              accessibilityRole="link"
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text size={14} color={color} style={{ textDecorationLine: 'underline' }}>
                {l.text}
              </Text>
            </Touchable>
          ) : (
            <Text key={l.key} size={l.key === 'model' ? 12.5 : 14} mono={l.key === 'model'} color={color}>
              {l.text}
            </Text>
          );
        })}
      </View>
      {r.screenshot ? (
        <Image
          source={{ uri: r.screenshot.url }}
          accessibilityLabel={r.screenshot.alt || jobWordsHere.receipt.screenshot}
          style={{
            marginTop: 10,
            width: '100%',
            aspectRatio: 16 / 10,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line,
          }}
          resizeMode="cover"
        />
      ) : null}
      {/* A new run's answer starts folded again. */}
      <Answer key={`${handoff.id}:${handoff.endedAt}`} handoff={handoff} />
    </View>
  );
}

/**
 * T3 Code's whole answer, folded under the receipt until the person opens it, as a council member's on its row: read on
 * the phone without T3 Code, the rest there when the thread keeps only its start.
 */
function Answer({ handoff }: { handoff: Handoff }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const [open, setOpen] = useState(false);
  const answer = jobAnswer(handoff);
  if (!answer) return null;
  const url = answer.cut ? answer.url : null;
  const word = open ? jobWordsHere.answer.hide : jobWordsHere.answer.read;
  return (
    <View style={{ marginTop: 4 }} testID="job-answer">
      <Touchable
        onPress={() => setOpen((o) => !o)}
        feedback="wash"
        ringRadius={theme.radii.button}
        accessibilityRole="button"
        accessibilityLabel={word}
        accessibilityState={{ expanded: open }}
        style={{
          alignSelf: 'flex-start',
          minHeight: TARGET,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          marginHorizontal: -8,
          paddingHorizontal: 8,
          borderRadius: theme.radii.button,
        }}
      >
        <Text size={14} weight={600} color={theme.colors.ink2}>
          {word}
        </Text>
        {open ? (
          <ChevronUp size={16} color={theme.colors.mut} />
        ) : (
          <ChevronDown size={16} color={theme.colors.mut} />
        )}
      </Touchable>
      {open ? (
        <View
          style={{ gap: 2, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: theme.colors.line }}
          testID="job-answer-text"
        >
          <RichText
            text={answer.text}
            color={theme.colors.ink2}
            accentColor={theme.colors.brand}
            codeBackground={theme.colors.sf2}
            size={14.5}
            lh={1.45}
            selectable
          />
          {url ? (
            <Touchable
              onPress={() => openUrl(url)}
              feedback="wash"
              ringRadius={theme.radii.button}
              accessibilityRole="link"
              accessibilityLabel={jobWordsHere.answer.rest}
              style={{
                alignSelf: 'flex-start',
                minHeight: TARGET,
                justifyContent: 'center',
                marginHorizontal: -8,
                paddingHorizontal: 8,
                borderRadius: theme.radii.button,
              }}
            >
              <Text size={14} weight={600} color={theme.colors.brand}>
                {jobWordsHere.answer.rest}
              </Text>
            </Touchable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
