/**
 * Nothing in the Inbox needs the person: Dusty's day off (painted-dusty.md), a different painting each day (the same
 * for everyone that day), with what he does today under the words. It is read once, so the screen doesn't change while
 * someone looks at it.
 */
import { dailyFigureAt } from '@whombat/avatars/daily';
import { needsYouWords } from '@whombat/client';
import { useState } from 'react';
import { View } from 'react-native';
import { DustyMoment } from '../../avatars/DustyMoment';
import { useAgentWords } from '../../data/useAgent';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { TARGET } from '../../ui/readState';

/** His height on a tall phone; `DustyMoment` makes him smaller on a short one and leaves him out on a very short one. */
const DAY_OFF_HEIGHT = 240;

export function DayOff({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: { label: string; onPress: () => void };
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = useAgentWords();
  const [figure] = useState(() => dailyFigureAt(new Date()));
  return (
    <View
      testID={`needs-you-day-off-${figure}`}
      accessibilityLiveRegion="polite"
      style={{
        gap: 10,
        alignItems: 'center',
        borderRadius: 20,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        paddingHorizontal: 22,
        paddingTop: 26,
        paddingBottom: 24,
      }}
    >
      <DustyMoment pose={figure} height={DAY_OFF_HEIGHT} />
      <Text
        size={23}
        weight={700}
        lh={1.25}
        color={theme.colors.ink}
        accessibilityRole="header"
        style={{ textAlign: 'center' }}
      >
        {title}
      </Text>
      <Text
        size={15.5}
        lh={1.5}
        color={theme.colors.ink2}
        style={{ textAlign: 'center', fontStyle: 'italic' }}
      >
        {needsYouWords(rawLocale).daily(figure, words)}
      </Text>
      {body ? (
        <Text size={15.5} lh={1.55} color={theme.colors.ink2} style={{ textAlign: 'center', marginTop: 4 }}>
          {body}
        </Text>
      ) : null}
      {action ? (
        <Button
          label={action.label}
          variant="secondary"
          wrap
          onPress={action.onPress}
          style={{ minHeight: TARGET, marginTop: 6 }}
        />
      ) : null}
    </View>
  );
}
