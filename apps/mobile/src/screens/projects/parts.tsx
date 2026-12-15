/**
 * The Projects place's shared pieces on the phone (docs/decisions/projects.md): a section's head with its rule, a
 * project's lettered tile, the marks of work (at work, waiting for the person, quiet, stopped), the assistant's line,
 * today's numbers as a row of tiles to swipe (each opens its list), T3 Code's state when it can't be read, and the settle
 * line with What the assistant did and Settle quiet threads.
 */
import { HUMAN_INITIALS_COLOR, toneFor } from '@whombat/avatars';
import { problemText } from '@whombat/client';
import { useSettleThreads } from '@whombat/client/react';
import type { CodeProjectId, CodeSettleLine, CodeT3State } from '@whombat/core';
import { formatClock } from '@whombat/core/text';
import { type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { WhombatAvatar } from '../../avatars/Avatars';
import { useBurrowBase } from '../../data/BurrowProvider';
import {
  type CodeTileView,
  type CodeWorkTone,
  quietReason,
  settledWhy,
  settleHead,
} from '../../data/codeProjects';
import { useTheAgentHere } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { StateMark } from '../../ui/projectCard';
import { Touchable } from '../../ui/Touchable';
import { showFailure } from '../feedback';

/** The page's sides, as the other tabs' lists. */
export const PAGE_SIDE = 16;

/** “AT WORK · 3” and a hairline to the edge, as the mockup's section heads. */
export function SectionHead({ title, count }: { title: string; count?: number }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const words = count === undefined ? title : t('codeProjects.section.count', { title, count });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 22, paddingBottom: 10 }}>
      <Text
        size={11}
        weight={500}
        mono
        uppercase
        tracking={0.06}
        color={theme.colors.mut}
        accessibilityRole="header"
      >
        {words}
      </Text>
      <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.line }} />
    </View>
  );
}

/** A project's tile: its first letter on a tone of its own (the avatars' fixed tones, the same in both themes). */
export function ProjectMark({ seed, letter, size = 32 }: { seed: string; letter: string; size?: number }) {
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        backgroundColor: toneFor(seed),
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text size={Math.round(size * 0.44)} weight={700} color={HUMAN_INITIALS_COLOR}>
        {letter}
      </Text>
    </View>
  );
}

/** A piece of work's mark: the project card's (live, waiting, quiet) and a red dot for one that stopped. */
export function WorkMark({ tone }: { tone: CodeWorkTone }) {
  const theme = useTheme();
  if (tone !== 'bad') return <StateMark tone={tone} />;
  return (
    <View style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.bad }} />
    </View>
  );
}

/** The assistant's line at the top of a page: its face and what it says of the work. */
export function AssistantLine({ text }: { text: string }) {
  const agent = useTheAgentHere();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingBottom: 6 }}>
      {agent ? <WhombatAvatar size={26} label={agent.name} /> : <WhombatAvatar size={26} silhouette />}
      <Text size={15} lh={1.45} style={{ flex: 1, paddingTop: 3 }}>
        {text}
      </Text>
    </View>
  );
}

/** T3 Code not connected, or not answering: one quiet line, the page shows what was last seen. */
export function T3Notice({ t3 }: { t3: CodeT3State }) {
  const theme = useTheme();
  const { t } = useMobileT();
  if (t3 === 'ready') return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        marginTop: 10,
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {t(`codeProjects.t3.${t3}`)}
      </Text>
    </View>
  );
}

const TILE_WIDTH = 132;

/**
 * Today's numbers as a row to swipe: the label, today's count big, Landed's “by pull request”, this week's total; each
 * tile opens its list.
 */
export function TodayTiles({
  tiles,
  onOpen,
}: {
  tiles: readonly CodeTileView[];
  onOpen: (tile: CodeTileView) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -PAGE_SIDE, flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: PAGE_SIDE }}
    >
      {tiles.map((tile) => (
        <Touchable
          key={tile.tile}
          testID={`code-tile-${tile.tile}`}
          onPress={() => onOpen(tile)}
          feedback="wash"
          ringRadius={16}
          accessibilityRole="button"
          accessibilityLabel={tile.spoken}
          accessibilityHint={t('codeProjects.tile.hint')}
          style={{
            width: TILE_WIDTH,
            minHeight: 44,
            paddingVertical: 12,
            paddingHorizontal: 12,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
            gap: 2,
          }}
        >
          <Text size={12.5} weight={500} color={theme.colors.ink2} numberOfLines={1}>
            {tile.label}
          </Text>
          <Text size={26} weight={700} tracking={-0.02}>
            {String(tile.today)}
          </Text>
          {tile.sub ? (
            <Text size={11.5} color={theme.colors.mut} numberOfLines={1}>
              {tile.sub}
            </Text>
          ) : null}
          <Text size={11.5} mono color={theme.colors.mut} numberOfLines={1}>
            {tile.week}
          </Text>
        </Touchable>
      ))}
    </ScrollView>
  );
}

/** A link-like word in a line of text, at least 44pt tall to press. */
export function LineButton({
  label,
  onPress,
  expanded,
}: {
  label: string;
  onPress: () => void;
  expanded?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      hitSlop={{ top: 10, bottom: 10 }}
      style={{ alignSelf: 'flex-start', minHeight: 24, justifyContent: 'center', paddingVertical: 2 }}
    >
      <Text size={14} weight={600} color={theme.colors.brand}>
        {label}
      </Text>
    </Touchable>
  );
}

/**
 * The settle line: what the assistant settled today (What it did opens the log), and the quiet threads it can't prove
 * finished (Settle quiet threads opens them, each with Settle). A refused one says why.
 */
export function SettleLine({ settle, assistant }: { settle: CodeSettleLine; assistant: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug, timeZone } = useBurrowBase();
  const [logOpen, setLogOpen] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const run = useSettleThreads(slug);
  const settling = run.isPending ? (run.variables?.threads[0]?.threadId ?? null) : null;
  const settleOne = (threadId: string, codeProjectId: CodeProjectId | null) =>
    run.mutate(
      { threads: [{ threadId, codeProjectId }] },
      {
        onSuccess: (r) => {
          const why = r.refused.find((x) => x.threadId === threadId)?.why;
          setRefused((was) => {
            const next = { ...was };
            if (why) next[threadId] = why;
            else delete next[threadId];
            return next;
          });
        },
        onError: (error) =>
          showFailure(problemText(error, t('codeProjects.settle.failed'), rawLocale), rawLocale),
      },
    );
  return (
    <View
      testID="code-settle-line"
      style={{
        marginTop: 22,
        padding: 14,
        borderRadius: 16,
        backgroundColor: theme.colors.sf2,
        gap: 8,
      }}
    >
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {settleHead(settle.today, assistant, rawLocale)}
      </Text>
      {settle.log.length ? (
        <LineButton
          label={logOpen ? t('codeProjects.settle.hide') : t('codeProjects.settle.log', { assistant })}
          expanded={logOpen}
          onPress={() => setLogOpen((o) => !o)}
        />
      ) : null}
      {logOpen
        ? settle.log.map((s) => (
            <View key={`${s.threadId}:${s.at}`} style={{ flexDirection: 'row', gap: 10 }}>
              <Text size={12.5} mono color={theme.colors.mut} style={{ paddingTop: 1 }}>
                {formatClock(s.at, timeZone)}
              </Text>
              <View style={{ flex: 1 }}>
                <Text size={13.5} lh={1.4}>
                  {t('codeProjects.settle.logLine', { title: s.title })}
                </Text>
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {settledWhy(s.why, assistant, rawLocale)}
                </Text>
              </View>
            </View>
          ))
        : null}
      {settle.quiet.length ? (
        <>
          <Text size={14} lh={1.45} color={theme.colors.ink2} style={{ paddingTop: 4 }}>
            {t('codeProjects.settle.quiet', { count: settle.quiet.length, assistant })}
          </Text>
          {settle.listOnly ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {t('codeProjects.settle.listOnly', { assistant })}
            </Text>
          ) : null}
          <LineButton
            label={quietOpen ? t('codeProjects.settle.hide') : t('codeProjects.settle.open')}
            expanded={quietOpen}
            onPress={() => setQuietOpen((o) => !o)}
          />
        </>
      ) : null}
      {quietOpen
        ? settle.quiet.map((q) => (
            <View
              key={q.threadId}
              testID={`code-quiet-${q.threadId}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingTop: 8,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={14} weight={500} numberOfLines={2}>
                  {q.title}
                </Text>
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {refused[q.threadId] ?? quietReason(q.reason, assistant, rawLocale)}
                </Text>
              </View>
              <Button
                label={t('codeProjects.settle.one')}
                variant="secondary"
                busy={settling === q.threadId}
                accessibilityLabel={`${t('codeProjects.settle.one')}: ${q.title}`}
                onPress={() => settleOne(q.threadId, q.codeProjectId)}
              />
            </View>
          ))
        : null}
    </View>
  );
}

/** A card on a page: the surface, its radius and padding, as the mockup's work cards. */
export function Card({ children, label, testID }: { children: ReactNode; label?: string; testID?: string }) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      style={{
        marginBottom: 10,
        paddingVertical: 13,
        paddingHorizontal: 14,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        gap: 8,
      }}
    >
      {children}
    </View>
  );
}
