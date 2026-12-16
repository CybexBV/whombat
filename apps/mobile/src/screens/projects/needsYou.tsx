/**
 * What waits for the person in a project (docs/decisions/projects.md), on its page and in All projects' Waiting for
 * you: an Inbox item about the project, which opens with all its answers as in the Inbox, and what a thread asks — a
 * handed thread's question answered here, a plan or a permission approved in T3 Code, the person's own thread answered
 * there or handed over. `why` adds what it holds up, what to do and what happens when it is left.
 */
import { problemText } from '@whombat/client';
import { useAnswerThread, useHandThread } from '@whombat/client/react';
import type { NeedsYouItem } from '@whombat/core';
import { useState } from 'react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import type { CodeAskView, CodeWorkTone } from '../../data/codeProjects';
import type { DecisionWords } from '../../data/projectBoard';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { useOpenUrl } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { ExternalLink } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { showFailure } from '../feedback';
import { Card, SmallButton, WorkMark } from './parts';

/** What a decision holds up, what to do and what happens when it waits, under its own words. */
function DecisionWhy({ why }: { why: DecisionWords }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 2, paddingTop: 2 }}>
      {why.impact ? (
        <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
          {why.impact}
        </Text>
      ) : null}
      <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
        {why.advice}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {why.ifLeft}
      </Text>
    </View>
  );
}

/** One of the Inbox's items about this project: tapped, it opens with all its answers, as in the Inbox. */
export function InboxRow({
  item,
  onPress,
  why,
}: {
  item: NeedsYouItem;
  onPress: () => void;
  why?: DecisionWords;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const tone: CodeWorkTone = item.severity === 'bad' ? 'bad' : item.severity === 'warn' ? 'warn' : 'calm';
  return (
    <Touchable
      testID={`code-inbox-${item.id}`}
      onPress={onPress}
      feedback="wash"
      ringRadius={18}
      accessibilityRole="button"
      accessibilityLabel={[item.title, item.body, why?.advice, why?.ifLeft].filter(Boolean).join('. ')}
      accessibilityHint={t('codeProjects.inbox.hint')}
      style={{
        marginBottom: 10,
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        paddingVertical: 13,
        paddingHorizontal: 14,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View style={{ paddingTop: 3 }}>
        <WorkMark tone={tone} />
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text size={15} weight={600}>
          {item.title}
        </Text>
        {item.body ? (
          <Text size={13.5} lh={1.4} color={theme.colors.ink2} numberOfLines={3}>
            {item.body}
          </Text>
        ) : null}
        {why ? <DecisionWhy why={why} /> : null}
      </View>
    </Touchable>
  );
}

/**
 * What a thread asks: a handed thread's question is answered here (one of its options, or the person's own words); a
 * plan or a permission is approved in T3 Code; the person's own thread is answered there or handed over.
 */
export function AskCard({
  ask,
  codeProjectId,
  threadTitle,
  onTalk,
  why,
}: {
  ask: CodeAskView;
  codeProjectId: string;
  threadTitle: string;
  onTalk: (thread: string) => void;
  why?: DecisionWords;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const openUrl = useOpenUrl();
  const agent = useAgentWords();
  const answer = useAnswerThread(slug, codeProjectId);
  const hand = useHandThread(slug, codeProjectId);
  const [words, setWords] = useState('');
  const [gone, setGone] = useState(false);
  const failed = (error: unknown) => {
    if ((error as { status?: number }).status === 409) {
      setGone(true);
      return;
    }
    showFailure(problemText(error, t('codeProjects.ask.failed'), rawLocale), rawLocale);
  };
  const busyOption = answer.isPending ? (answer.variables?.option ?? null) : null;
  const field = textMetrics({ size: 15 });
  return (
    <Card testID={`code-ask-${ask.threadId}`} waiting={!ask.hand}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ paddingTop: 3 }}>
          <WorkMark tone="warn" />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {ask.from}
          </Text>
          <Text size={15} weight={600} lh={1.4}>
            {ask.text}
          </Text>
          {ask.note ? (
            <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
              {ask.note}
            </Text>
          ) : null}
          {why ? <DecisionWhy why={why} /> : null}
          {gone ? (
            <Text size={13} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
              {t('codeProjects.ask.gone')}
            </Text>
          ) : null}
        </View>
      </View>
      {ask.words ? (
        <View style={{ gap: 8 }}>
          <TextInput
            value={words}
            onChangeText={setWords}
            placeholder={t('codeProjects.ask.replyPlaceholder')}
            accessibilityLabel={t('codeProjects.ask.reply')}
            placeholderTextColor={theme.colors.placeholder}
            selectionColor={theme.colors.brand}
            multiline
            style={{
              minHeight: 44,
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.line2,
              backgroundColor: theme.colors.bg,
              color: theme.colors.ink,
              fontFamily: field.fontFamily,
              fontSize: field.fontSize,
            }}
          />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
            <SmallButton
              label={t('codeProjects.ask.send')}
              primary
              disabled={!words.trim() || gone}
              busy={answer.isPending && !busyOption}
              onPress={() =>
                answer.mutate({ threadId: ask.threadId, words: words.trim() }, { onError: failed })
              }
            />
          </View>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 24, paddingTop: 2 }}>
        {ask.options.map((option, i) => (
          <SmallButton
            key={option}
            label={option}
            primary={i === 0}
            disabled={gone || (answer.isPending && busyOption !== option)}
            busy={busyOption === option}
            onPress={() => answer.mutate({ threadId: ask.threadId, option }, { onError: failed })}
          />
        ))}
        {ask.openLabel && ask.url ? (
          <SmallButton
            label={ask.openLabel}
            primary={!ask.options.length}
            icon={ExternalLink}
            onPress={() => ask.url && openUrl(ask.url)}
          />
        ) : null}
        {ask.hand ? (
          <SmallButton
            label={ask.hand}
            busy={hand.isPending}
            onPress={() =>
              hand.mutate(
                { threadId: ask.threadId, handed: true },
                {
                  onError: (error) =>
                    showFailure(
                      problemText(
                        error,
                        t('codeProjects.work.handFailed', { assistant: agent.Name }),
                        rawLocale,
                      ),
                      rawLocale,
                    ),
                },
              )
            }
          />
        ) : null}
        {ask.talk ? <SmallButton label={ask.talk} onPress={() => onTalk(threadTitle)} /> : null}
      </View>
    </Card>
  );
}
