/**
 * The parts of a project in the phone's `/code` sheet (Whombat docs/decisions/prompts.md): Whole project, then each main
 * part T3 Code's look found (its name, one line, its folders), each a checkbox row; under them when the list was found
 * and Look again, that it looks again now, that the look found nothing, or that the first look is under way.
 */
import { type PromptPartsShown, promptLookedWord, promptWords, togglePromptPart } from '@whombat/client';
import { interpolate } from '@whombat/core/i18n';
import type { ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Touchable } from '../ui/Touchable';

export interface CodeJobPartsProps {
  shown: PromptPartsShown;
  /** The parts ticked, by name; none: the whole project. */
  ticked: readonly string[];
  onTicked: (names: string[]) => void;
  projectTitle: string;
  onLookAgain: () => void;
  now: Date;
}

export function CodeJobParts({ shown, ticked, onTicked, projectTitle, onLookAgain, now }: CodeJobPartsProps) {
  const { rawLocale } = useI18n();
  const w = promptWords(rawLocale);
  const theme = useTheme();

  if (shown.kind === 't3')
    return (
      <View accessibilityLiveRegion="polite" style={{ paddingHorizontal: 18 }}>
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {w.t3[shown.t3]}
        </Text>
      </View>
    );

  const lookAgain = (
    <Touchable
      testID="code-parts-again"
      onPress={onLookAgain}
      feedback="wash"
      ringRadius={8}
      accessibilityRole="button"
      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8, borderRadius: 8 }}
    >
      <Text size={13.5} weight={600} color={theme.colors.brand}>
        {w.code.partsLookAgain}
      </Text>
    </Touchable>
  );

  const row = (
    key: string,
    on: boolean,
    title: string,
    line: string,
    paths: string | null,
    flip: () => void,
  ) => (
    <Touchable
      key={key}
      testID={`code-part-${key}`}
      onPress={flip}
      feedback="wash"
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={title}
      accessibilityHint={line || undefined}
      style={{
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        paddingVertical: 10,
        paddingHorizontal: 18,
        borderTopWidth: key === 'whole' ? 0 : 1,
        borderTopColor: theme.colors.line,
        backgroundColor: on ? theme.colors.sel : 'transparent',
      }}
    >
      <Text size={14} weight={600} color={theme.colors.brand} style={{ width: 16, textAlign: 'center' }}>
        {on ? '✓' : ''}
      </Text>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15} weight={600} numberOfLines={1}>
          {title}
        </Text>
        {line ? (
          <Text size={13} lh={1.4} color={theme.colors.ink2}>
            {line}
          </Text>
        ) : null}
        {paths ? (
          <Text size={12} mono color={theme.colors.mut} numberOfLines={1}>
            {paths}
          </Text>
        ) : null}
      </View>
    </Touchable>
  );

  const quietRow = (children: ReactNode, state: string) => (
    <View
      testID={`code-parts-${state}`}
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        paddingHorizontal: 18,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {children}
    </View>
  );

  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      {row('whole', ticked.length === 0, w.code.partsWhole, w.code.partsWholeHint, null, () => onTicked([]))}
      {shown.kind === 'list'
        ? shown.parts.map((p) =>
            row(
              p.name,
              ticked.includes(p.name),
              p.name,
              p.about,
              p.paths.length ? p.paths.join(' · ') : null,
              () => onTicked(togglePromptPart(ticked, p.name)),
            ),
          )
        : null}
      {shown.kind === 'list'
        ? quietRow(
            <>
              <Text size={12.5} color={theme.colors.mut} style={{ flex: 1 }}>
                {shown.lookedAt ? promptLookedWord(shown.lookedAt, now, rawLocale) : ''}
              </Text>
              {shown.looking ? (
                <Text size={12.5} color={theme.colors.mut}>
                  {w.code.partsLookingAgain}
                </Text>
              ) : (
                lookAgain
              )}
            </>,
            shown.looking ? 'again' : 'found',
          )
        : shown.kind === 'failed'
          ? quietRow(
              <>
                <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
                  {w.code.partsFailed}
                </Text>
                {lookAgain}
              </>,
              'failed',
            )
          : quietRow(
              <>
                <ActivityIndicator size="small" color={theme.colors.mut} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                    {interpolate(w.code.partsLooking, { project: projectTitle })}
                  </Text>
                  <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                    {w.code.partsLookingHint}
                  </Text>
                </View>
              </>,
              'looking',
            )}
    </View>
  );
}
