/** The compact live card of a run at work, under its message in a conversation. */
import { cardFrameWords } from '@whombat/client';
import { formatDuration } from '@whombat/core';
import { View } from 'react-native';
import type { RunSettledModel } from '../data/messages';
import { useI18n, useMobileT } from '../i18n';
import { RUN_SECONDS_BELOW_MS } from '../lib/elapsed';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CardMarkGlyph } from './cardFrame';
import { chipsLabel, RunChipsView, RunProgressBar, useElapsedClock } from './chat';
import { ChevronDown } from './icons';
import { Touchable } from './Touchable';

/**
 * A live run that changed something (docs/decisions/card-settle.md AP-733): the compact live card — its title, the 6dp
 * bar, `Now: …` and how long it has run (ticking), its PR and diff chips, “Watch ›” to the run, and a control that opens
 * the full card in place.
 */
export function LiveRunCardView({
  run,
  clock,
  onWatch,
  onOpen,
}: {
  run: RunSettledModel;
  /** The app clock (ms). */
  clock: () => number;
  /** Opens the run; without it (a member's card) there is no “Watch ›”. */
  onWatch?: () => void;
  onOpen: () => void;
}) {
  const { rawLocale } = useI18n();
  const cardFrameWordsHere = cardFrameWords(rawLocale);

  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const nowMs = useElapsedClock(clock, run.startedAt, RUN_SECONDS_BELOW_MS);
  const elapsed = formatDuration(Math.max(0, nowMs - new Date(run.startedAt).getTime()), rawLocale);
  return (
    <View
      style={{
        alignSelf: 'stretch',
        gap: 6,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        paddingTop: 12,
        paddingBottom: 2,
        paddingHorizontal: 14,
      }}
    >
      <View
        accessible
        accessibilityLabel={[
          run.title,
          run.now,
          tMobile('screens2.chat.soFar', { elapsed }),
          chipsLabel(run.chips, rawLocale),
        ]
          .filter(Boolean)
          .join(', ')}
        style={{ gap: 6 }}
      >
        {/* The cards' status line (docs/decisions/chat-threads-cards.md), how long it has run at its end. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <CardMarkGlyph mark="working" />
          <Text size={12.5} weight={500} color={theme.colors.ink2} style={{ flex: 1 }}>
            {cardFrameWordsHere.marks.working}
            <Text size={12.5} color={theme.colors.mut}>{` · ${cardFrameWordsHere.kinds.run}`}</Text>
          </Text>
          <Text size={12} weight={500} mono color={theme.colors.mut}>
            {elapsed}
          </Text>
        </View>
        <Text size={15.5} weight={600} numberOfLines={2}>
          {run.title}
        </Text>
        <RunProgressBar progress={run.progress} height={6} style={{ marginVertical: 2 }} />
        {run.now ? (
          <Text size={13.5} lh={1.4} color={theme.colors.ink2} numberOfLines={1}>
            {run.now}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, marginTop: -4 }}>
        <View style={{ flex: 1 }}>
          <RunChipsView chips={run.chips} />
        </View>
        {onWatch ? (
          <Touchable
            onPress={onWatch}
            feedback="wash"
            accessibilityRole="link"
            accessibilityLabel={tMobile('screens2.chat.watchRun', { title: run.title })}
            ringRadius={10}
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
          >
            <Text size={13.5} weight={500} color={theme.colors.brand}>
              {run.link}
            </Text>
          </Touchable>
        ) : null}
        <Touchable
          onPress={onOpen}
          feedback="wash"
          accessibilityRole="button"
          accessibilityLabel={tMobile('ui.show-card')}
          accessibilityState={{ expanded: false }}
          ringRadius={12}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -12 }}
        >
          <ChevronDown size={18} color={theme.colors.mut} strokeWidth={2} />
        </Touchable>
      </View>
    </View>
  );
}
