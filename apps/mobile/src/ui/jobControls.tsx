/**
 * Interactive sub-sections of the mobile unified T3 Code job card (`job.tsx`): active helpers, plan approval bar,
 * single/multi/free-text questions, live queued messages, remote activity log and inline message composer.
 */
import {
  type JobHelpersView,
  type JobMaker,
  type JobQuestionItem,
  type jobQueue,
  jobWords,
} from '@whombat/client';
import { useHandoffActivity, useJobActions } from '@whombat/client/react';
import type { Handoff } from '@whombat/core';
import { makerColors } from '@whombat/tokens';
import { useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { showToast } from '../data/toast';
import { useI18n } from '../i18n';
import { useOpenUrl } from '../navigation/hooks';
import { showFailure, showNotThrough } from '../screens/feedback';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { Check, ExternalLink, FileText, Pencil, Play, SquareTerminal, Trash, X } from './icons';
import { Touchable } from './Touchable';
import { hitSlopFor } from './touchTarget';

/** iOS's 44pt, Android's 48dp. */
export const JOB_TARGET = Platform.OS === 'android' ? 48 : 44;
export const JOB_PAD = { paddingHorizontal: 14, paddingVertical: 12 } as const;

export function makerDotColor(maker: JobMaker, themeName: 'light' | 'dark', fallback: string): string {
  const m = makerColors[themeName];
  if (maker === 'claude') return m.makerClaude;
  if (maker === 'openai') return m.makerOpenai;
  if (maker === 'gemini') return m.makerGemini;
  return fallback;
}

export function JobKicker({ title, count }: { title: string; count?: string | null }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, flexShrink: 1 }}>
      <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
        {title.toUpperCase()}
      </Text>
      {count ? (
        <Text size={13} color={theme.colors.ink2} numberOfLines={1} style={{ flexShrink: 1 }}>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

export function HelpersPart({ helpers }: { helpers: JobHelpersView }) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const openUrl = useOpenUrl();
  return (
    <View style={{ gap: 8 }}>
      <JobKicker title={jobWordsHere.helpers.title} count={helpers.summary} />
      <View style={{ gap: 6 }}>
        {helpers.rows.map((h) => (
          <View
            key={h.id}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.line,
              backgroundColor: theme.colors.bg,
            }}
          >
            <View style={{ width: 16, alignItems: 'center' }}>
              {h.state === 'working' ? (
                <View
                  style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.status.working }}
                />
              ) : h.state === 'failed' ? (
                <X size={12} color={theme.colors.bad} />
              ) : (
                <Check size={12} color={theme.colors.ok} />
              )}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={13.5} weight={500} color={theme.colors.ink} numberOfLines={1}>
                {h.title}
              </Text>
              {h.step ? (
                <Text size={12} color={theme.colors.mut} numberOfLines={1}>
                  {h.step}
                </Text>
              ) : null}
            </View>
            {h.modelLabel ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 5,
                  backgroundColor: theme.colors.sf2,
                }}
              >
                {h.maker ? (
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: makerDotColor(h.maker, theme.name, theme.colors.mut),
                    }}
                  />
                ) : null}
                <Text size={11} mono color={theme.colors.ink2}>
                  {h.modelLabel}
                </Text>
              </View>
            ) : null}
            {h.time ? (
              <Text size={11} mono color={theme.colors.mut}>
                {h.time}
              </Text>
            ) : null}
            {h.url ? (
              <Touchable
                onPress={() => openUrl(h.url as string)}
                feedback="fade"
                accessibilityRole="link"
                accessibilityLabel={h.title}
                hitSlop={hitSlopFor(32)}
                style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}
              >
                <ExternalLink size={13} color={theme.colors.mut} />
              </Touchable>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

export function PlanWaitPart({
  slug,
  conversationId,
  handoffId,
  onRequestChanges,
}: {
  slug: string;
  conversationId: string;
  handoffId: string;
  onRequestChanges: () => void;
}) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const { send } = useJobActions(slug, conversationId);
  const approve = async () => {
    try {
      const r = await send.mutateAsync({
        handoffId,
        text: jobWordsHere.planWait.approveText,
        mode: 'steer',
      });
      if (r.status === 'ok') showToast(jobWordsHere.planWait.approved);
      else showNotThrough(r, jobWordsHere.message.failed, rawLocale);
    } catch {
      showFailure(jobWordsHere.message.failed, rawLocale);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      <Text size={14} weight={600} color={theme.colors.warnText}>
        {jobWordsHere.planWait.title}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Touchable
          onPress={() => void approve()}
          disabled={send.isPending}
          feedback="wash"
          accessibilityRole="button"
          ringRadius={theme.radii.button}
          style={{
            flex: 1,
            minHeight: JOB_TARGET,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            borderRadius: theme.radii.button,
            backgroundColor: theme.colors.btn,
            opacity: send.isPending ? 0.5 : 1,
          }}
        >
          <Play size={13} color={theme.colors.btnfg} />
          <Text size={14} weight={600} color={theme.colors.btnfg}>
            {jobWordsHere.planWait.approve}
          </Text>
        </Touchable>
        <Touchable
          onPress={onRequestChanges}
          disabled={send.isPending}
          feedback="wash"
          accessibilityRole="button"
          ringRadius={theme.radii.button}
          style={{
            flex: 1,
            minHeight: JOB_TARGET,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: theme.radii.button,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.bg,
          }}
        >
          <Text size={14} weight={500} color={theme.colors.ink}>
            {jobWordsHere.planWait.change}
          </Text>
        </Touchable>
      </View>
    </View>
  );
}

export function QuestionPart({
  slug,
  conversationId,
  handoffId,
  requestId,
  questions,
}: {
  slug: string;
  conversationId: string;
  handoffId: string;
  requestId: string;
  questions: readonly JobQuestionItem[];
}) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const { answer } = useJobActions(slug, conversationId);
  const [sent, setSent] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string | string[]>>({});
  const first = questions[0];
  if (!first) return null;
  const isOneTap = questions.length === 1 && !first.multiSelect && first.options.length > 0;

  const submitAll = async (answers: Record<string, string | string[]>, summaryLabel: string) => {
    try {
      const r = await answer.mutateAsync({ handoffId, requestId, answers });
      if (r.status === 'ok') {
        setSent(summaryLabel);
        showToast(
          questions.length > 1
            ? jobWordsHere.question.answeredMany
            : jobWordsHere.question.answered(summaryLabel),
        );
      } else showNotThrough(r, jobWordsHere.question.failed, rawLocale);
    } catch {
      showFailure(jobWordsHere.question.failed, rawLocale);
    }
  };

  if (isOneTap) {
    return (
      <View>
        <JobKicker title={jobWordsHere.question.title} />
        <Text size={15.5} weight={600} color={theme.colors.ink} style={{ marginTop: 6 }}>
          {first.text}
        </Text>
        <View style={{ gap: 8, marginTop: 10 }}>
          {first.options.map((o) => (
            <Touchable
              key={o.label}
              onPress={() => void submitAll({ [first.questionId]: o.label }, o.label)}
              disabled={answer.isPending || sent !== null}
              feedback="wash"
              accessibilityRole="button"
              accessibilityLabel={[o.label, o.description].filter(Boolean).join(', ')}
              accessibilityState={{ disabled: answer.isPending || sent !== null, selected: sent === o.label }}
              ringRadius={theme.radii.button}
              style={{
                minHeight: JOB_TARGET,
                justifyContent: 'center',
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: theme.radii.button,
                borderWidth: 1,
                borderColor: sent === o.label ? theme.colors.progress : theme.colors.line2,
                backgroundColor: theme.colors.bg,
                opacity: sent !== null && sent !== o.label ? 0.5 : 1,
              }}
            >
              <Text size={15} weight={600} color={theme.colors.ink}>
                {o.label}
              </Text>
              {o.description ? (
                <Text size={13} color={theme.colors.mut}>
                  {o.description}
                </Text>
              ) : null}
            </Touchable>
          ))}
        </View>
      </View>
    );
  }

  const toggleMulti = (qId: string, label: string) => {
    setPicked((prev) => {
      const cur = Array.isArray(prev[qId]) ? (prev[qId] as string[]) : [];
      return { ...prev, [qId]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] };
    });
  };

  const canSubmit = questions.every((q) => {
    const v = picked[q.questionId];
    return Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v.trim().length > 0;
  });

  const handleSubmit = () => {
    if (!canSubmit || answer.isPending) return;
    const out: Record<string, string | string[]> = {};
    for (const q of questions) {
      const v = picked[q.questionId];
      if (Array.isArray(v)) out[q.questionId] = v;
      else if (typeof v === 'string') out[q.questionId] = v.trim();
    }
    const firstVal = out[first.questionId];
    const summary = Array.isArray(firstVal) ? firstVal.join(', ') : (firstVal ?? '');
    void submitAll(out, summary);
  };

  return (
    <View style={{ gap: 12 }}>
      <JobKicker title={jobWordsHere.question.title} />
      {questions.map((q) => {
        const val = picked[q.questionId];
        return (
          <View key={q.questionId} style={{ gap: 6 }}>
            <Text size={15} weight={600} color={theme.colors.ink}>
              {q.text}
            </Text>
            {q.options.length === 0 ? (
              <TextInput
                value={typeof val === 'string' ? val : ''}
                onChangeText={(t) => setPicked((p) => ({ ...p, [q.questionId]: t }))}
                placeholder={jobWordsHere.question.placeholder}
                placeholderTextColor={theme.colors.placeholder}
                accessibilityLabel={q.text}
                style={{
                  minHeight: JOB_TARGET,
                  paddingHorizontal: 12,
                  borderRadius: theme.radii.button,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  backgroundColor: theme.colors.bg,
                  color: theme.colors.ink,
                  fontSize: 15,
                }}
              />
            ) : (
              <>
                {q.multiSelect ? (
                  <Text size={12.5} color={theme.colors.mut}>
                    {jobWordsHere.question.pickMany}
                  </Text>
                ) : null}
                <View style={{ gap: 8 }}>
                  {q.options.map((o) => {
                    const on = q.multiSelect ? Array.isArray(val) && val.includes(o.label) : val === o.label;
                    return (
                      <Touchable
                        key={o.label}
                        onPress={() =>
                          q.multiSelect
                            ? toggleMulti(q.questionId, o.label)
                            : setPicked((p) => ({ ...p, [q.questionId]: o.label }))
                        }
                        feedback="wash"
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                        ringRadius={theme.radii.button}
                        style={{
                          minHeight: JOB_TARGET,
                          justifyContent: 'center',
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderRadius: theme.radii.button,
                          borderWidth: 1,
                          borderColor: on ? theme.colors.brand : theme.colors.line2,
                          backgroundColor: on ? theme.colors.sel : theme.colors.bg,
                        }}
                      >
                        <Text size={14.5} weight={600} color={theme.colors.ink}>
                          {o.label}
                        </Text>
                        {o.description ? (
                          <Text size={12.5} color={theme.colors.mut}>
                            {o.description}
                          </Text>
                        ) : null}
                      </Touchable>
                    );
                  })}
                </View>
              </>
            )}
          </View>
        );
      })}
      <Touchable
        onPress={handleSubmit}
        disabled={!canSubmit || answer.isPending || sent !== null}
        feedback="wash"
        accessibilityRole="button"
        ringRadius={theme.radii.button}
        style={{
          minHeight: JOB_TARGET,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: theme.radii.button,
          backgroundColor: theme.colors.btn,
          opacity: !canSubmit || answer.isPending || sent !== null ? 0.5 : 1,
        }}
      >
        <Text size={15} weight={600} color={theme.colors.btnfg}>
          {jobWordsHere.question.submit}
        </Text>
      </Touchable>
    </View>
  );
}

export function QueuePart({
  slug,
  conversationId,
  handoffId,
  items,
}: {
  slug: string;
  conversationId: string;
  handoffId: string;
  items: NonNullable<ReturnType<typeof jobQueue>>;
}) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const { queue } = useJobActions(slug, conversationId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const run = async (action: 'promote' | 'edit' | 'cancel', queuedRunId: string, text?: string) => {
    try {
      const r = await queue.mutateAsync({
        handoffId,
        action,
        queuedRunId,
        ...(text !== undefined ? { text } : {}),
      });
      if (r.status === 'ok') {
        if (action === 'edit') setEditingId(null);
        showToast(
          action === 'promote'
            ? jobWordsHere.queue.promoted
            : action === 'edit'
              ? jobWordsHere.queue.edited
              : jobWordsHere.queue.cancelled,
        );
      } else showNotThrough(r, jobWordsHere.queue.failed, rawLocale);
    } catch {
      showFailure(jobWordsHere.queue.failed, rawLocale);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <JobKicker title={jobWordsHere.queue.title} count={String(items.length)} />
      {items.map((item) => (
        <View
          key={item.id}
          style={{
            padding: 10,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.bg,
            gap: 8,
          }}
        >
          {editingId === item.id ? (
            <>
              <TextInput
                autoFocus
                value={draft}
                onChangeText={setDraft}
                style={{
                  minHeight: JOB_TARGET,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  backgroundColor: theme.colors.sf,
                  color: theme.colors.ink,
                  fontSize: 14,
                }}
              />
              <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
                <Touchable
                  onPress={() => setEditingId(null)}
                  feedback="fade"
                  style={{ minHeight: JOB_TARGET, paddingHorizontal: 12, justifyContent: 'center' }}
                >
                  <Text size={14} color={theme.colors.ink2}>
                    {jobWordsHere.message.close}
                  </Text>
                </Touchable>
                <Touchable
                  onPress={() => draft.trim() && void run('edit', item.id, draft.trim())}
                  disabled={!draft.trim() || queue.isPending}
                  feedback="wash"
                  style={{
                    minHeight: JOB_TARGET,
                    paddingHorizontal: 14,
                    justifyContent: 'center',
                    borderRadius: theme.radii.button,
                    backgroundColor: theme.colors.btn,
                  }}
                >
                  <Text size={14} weight={600} color={theme.colors.btnfg}>
                    {jobWordsHere.queue.save}
                  </Text>
                </Touchable>
              </View>
            </>
          ) : (
            <>
              <Text size={13.5} color={theme.colors.ink}>
                {item.text}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Touchable
                  onPress={() => void run('promote', item.id)}
                  disabled={queue.isPending}
                  feedback="wash"
                  accessibilityRole="button"
                  style={{
                    minHeight: JOB_TARGET,
                    paddingHorizontal: 10,
                    justifyContent: 'center',
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.line2,
                    backgroundColor: theme.colors.sf,
                  }}
                >
                  <Text size={12.5} weight={600} color={theme.colors.ink}>
                    {jobWordsHere.queue.sendNow}
                  </Text>
                </Touchable>
                <Touchable
                  onPress={() => {
                    setEditingId(item.id);
                    setDraft(item.text);
                  }}
                  disabled={queue.isPending}
                  feedback="fade"
                  accessibilityRole="button"
                  accessibilityLabel={jobWordsHere.queue.edit}
                  style={{
                    minWidth: JOB_TARGET,
                    minHeight: JOB_TARGET,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Pencil size={14} color={theme.colors.mut} />
                </Touchable>
                <Touchable
                  onPress={() => void run('cancel', item.id)}
                  disabled={queue.isPending}
                  feedback="fade"
                  accessibilityRole="button"
                  accessibilityLabel={jobWordsHere.queue.cancel}
                  style={{
                    minWidth: JOB_TARGET,
                    minHeight: JOB_TARGET,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Trash size={14} color={theme.colors.mut} />
                </Touchable>
              </View>
            </>
          )}
        </View>
      ))}
    </View>
  );
}

export function ActivityPart({
  slug,
  conversationId,
  handoff,
}: {
  slug: string;
  conversationId: string;
  handoff: Handoff;
}) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const { data, isPending } = useHandoffActivity(slug, conversationId, handoff.id, true);
  const items = useMemo(() => {
    if (data?.items.length) return data.items;
    return handoff.steps.map((s, i) => ({
      id: `step-${i}`,
      position: i,
      kind: 'other' as const,
      text: s.text,
      detail: s.detail,
      status: s.done ? ('done' as const) : ('running' as const),
      at: null,
      by: null,
    }));
  }, [data, handoff.steps]);

  return (
    <View style={{ gap: 8 }}>
      <JobKicker title={jobWordsHere.activity.title} count={data?.total ? String(data.total) : null} />
      {isPending && !items.length ? (
        <Text size={13} color={theme.colors.mut}>
          {jobWordsHere.activity.loading}
        </Text>
      ) : !items.length ? (
        <Text size={13} color={theme.colors.mut}>
          {jobWordsHere.activity.empty}
        </Text>
      ) : (
        <View style={{ gap: 6 }}>
          {items.slice(-15).map((item) => (
            <View key={item.id} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
              <View style={{ width: 16, paddingTop: 2, alignItems: 'center' }}>
                {item.status === 'running' || item.status === 'waiting' ? (
                  <View
                    style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.status.working }}
                  />
                ) : item.status === 'failed' ? (
                  <X size={12} color={theme.colors.bad} />
                ) : item.kind === 'command' ? (
                  <SquareTerminal size={12} color={theme.colors.mut} />
                ) : item.kind === 'file' ? (
                  <FileText size={12} color={theme.colors.mut} />
                ) : (
                  <Check size={12} color={theme.colors.ok} />
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={13} color={theme.colors.ink2}>
                  {item.text}
                </Text>
                {item.detail ? (
                  <Text size={11.5} mono color={theme.colors.mut} numberOfLines={1}>
                    {item.detail}
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function MessageField({
  slug,
  conversationId,
  handoffId,
  mode,
  onModeChange,
  onClose,
}: {
  slug: string;
  conversationId: string;
  handoffId: string;
  mode: 'steer' | 'queue' | 'restart';
  onModeChange: (m: 'steer' | 'queue' | 'restart') => void;
  onClose: () => void;
}) {
  const { rawLocale } = useI18n();
  const jobWordsHere = jobWords(rawLocale);
  const theme = useTheme();
  const [text, setText] = useState('');
  const { send } = useJobActions(slug, conversationId);
  const submit = async () => {
    const t = text.trim();
    if (!t || send.isPending) return;
    try {
      const r = await send.mutateAsync({ handoffId, text: t, mode });
      if (r.status !== 'ok') {
        showNotThrough(r, jobWordsHere.message.failed, rawLocale);
        return;
      }
      showToast(
        mode === 'steer'
          ? jobWordsHere.message.sentNow
          : mode === 'restart'
            ? jobWordsHere.message.sentRestart
            : jobWordsHere.message.sentNext,
      );
      setText('');
      onClose();
    } catch {
      showFailure(jobWordsHere.message.failed, rawLocale);
    }
  };
  const hint =
    mode === 'steer'
      ? jobWordsHere.message.nowHint
      : mode === 'restart'
        ? jobWordsHere.message.restartHint
        : jobWordsHere.message.nextHint;
  const submitLabel =
    mode === 'steer'
      ? jobWordsHere.message.now
      : mode === 'restart'
        ? jobWordsHere.message.restart
        : jobWordsHere.message.next;

  return (
    <View style={[JOB_PAD, { gap: 8 }]}>
      <TextInput
        autoFocus
        value={text}
        onChangeText={setText}
        multiline
        placeholder={jobWordsHere.message.placeholder}
        placeholderTextColor={theme.colors.placeholder}
        accessibilityLabel={jobWordsHere.message.open}
        selectionColor={theme.colors.brand}
        style={{
          minHeight: 64,
          paddingVertical: 10,
          paddingHorizontal: 12,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.bg,
          color: theme.colors.ink,
          fontSize: 15,
          textAlignVertical: 'top',
        }}
      />
      <View style={{ flexDirection: 'row', gap: 6 }} accessibilityRole="radiogroup">
        {(['steer', 'queue', 'restart'] as const).map((m) => (
          <Touchable
            key={m}
            onPress={() => onModeChange(m)}
            feedback="fade"
            accessibilityRole="radio"
            accessibilityState={{ checked: mode === m }}
            style={{
              flex: 1,
              minHeight: JOB_TARGET,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: theme.radii.button,
              borderWidth: 1,
              borderColor: mode === m ? theme.colors.ink2 : theme.colors.line2,
              backgroundColor: mode === m ? theme.colors.sel : 'transparent',
            }}
          >
            <Text size={13} weight={mode === m ? 600 : 400} color={theme.colors.ink}>
              {m === 'steer'
                ? jobWordsHere.message.now
                : m === 'restart'
                  ? jobWordsHere.message.restart
                  : jobWordsHere.message.next}
            </Text>
          </Touchable>
        ))}
      </View>
      <Text size={12.5} color={theme.colors.mut}>
        {hint}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
        <Touchable
          onPress={() => {
            setText('');
            onClose();
          }}
          feedback="wash"
          accessibilityRole="button"
          style={{ minHeight: JOB_TARGET, paddingHorizontal: 14, justifyContent: 'center' }}
        >
          <Text size={15} color={theme.colors.ink2}>
            {jobWordsHere.message.close}
          </Text>
        </Touchable>
        <Touchable
          onPress={() => void submit()}
          disabled={!text.trim() || send.isPending}
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={{ disabled: !text.trim() || send.isPending }}
          ringRadius={theme.radii.button}
          style={{
            minHeight: JOB_TARGET,
            paddingHorizontal: 16,
            justifyContent: 'center',
            borderRadius: theme.radii.button,
            backgroundColor: theme.colors.btn,
            opacity: !text.trim() || send.isPending ? 0.5 : 1,
          }}
        >
          <Text size={15} weight={600} color={theme.colors.btnfg}>
            {submitLabel}
          </Text>
        </Touchable>
      </View>
    </View>
  );
}
