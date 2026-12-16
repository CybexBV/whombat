/**
 * Settings → the assistant → **Council** (Whombat docs/decisions/council.md; app council-phone.md): what a council is,
 * then the one council, to read — who T3 Code's council sits, a line per seat (a seat T3 Code can't run now muted, with
 * why), and that T3 Code's council skill decides who sits and how the council runs, changed in T3 Code. While T3 Code
 * isn't connected or can't be reached, why. Pulling down reads it again. An older Whombat (`unknown_op`) says it needs
 * an update.
 */
import { councilSetupWords } from '@whombat/client';
import { queryHook } from '@whombat/client/react';
import { api } from '@whombat/core';
import { useMemo } from 'react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { type CouncilSeatLine, type CouncilShown, councilPartView } from '../../data/councilSetups';
import { olderWhombat, olderWhombatProblem } from '../../data/olderWhombat';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ErrorState, Section, SkeletonRows } from '../../ui/primitives';
import { Note, type PartProps, PartScroll } from './parts';

/** `councils.setup`: who T3 Code's council sits and what T3 Code can run now. */
export const useCouncilSetup = queryHook(api.councils.setup);

export function CouncilPart({ profile }: PartProps) {
  const { rawLocale } = useI18n();
  const councilSetupWordsHere = councilSetupWords(rawLocale);
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const name = profile.agent.name;
  const query = useCouncilSetup({ params: { burrow: slug } }, { retry: false });
  const view = useMemo(
    () => (query.data ? councilPartView(query.data, name, rawLocale) : null),
    [query.data, name, rawLocale],
  );

  return (
    <PartScroll refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <View style={{ paddingHorizontal: 22, paddingBottom: 14 }}>
        <Text size={15} lh={1.5} color={theme.colors.ink2}>
          {councilSetupWordsHere.intro(name)}
        </Text>
      </View>
      {!view ? (
        query.error ? (
          olderWhombat(query.error) ? (
            <Section>
              <Note>{olderWhombatProblem(query.error, rawLocale)}</Note>
            </Section>
          ) : (
            <ErrorState
              text={olderWhombatProblem(query.error, rawLocale)}
              onRetry={() => void query.refetch()}
            />
          )
        ) : (
          <SkeletonRows count={1} lines={4} label={councilSetupWordsHere.title} />
        )
      ) : (
        <>
          {view.t3 ? (
            <Section>
              <Note>{view.t3}</Note>
            </Section>
          ) : null}
          <Section>
            <CouncilView council={view.council} />
          </Section>
        </>
      )}
    </PartScroll>
  );
}

/** The council: who T3 Code's council sits, and that its skill decides who sits and how it runs. */
function CouncilView({ council }: { council: CouncilShown }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={council.label}
      style={{ flexDirection: 'row', gap: 12, paddingVertical: 14, paddingHorizontal: 16, minHeight: 44 }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
        <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
          {council.text}
        </Text>
        {council.seats.length ? <Seats seats={council.seats} /> : null}
        {council.note ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {council.note}
          </Text>
        ) : null}
        {council.hint ? (
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {council.hint}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** The seats, one line each: the model and its thinking, the company after it; muted when it can't run now. */
function Seats({ seats }: { seats: readonly CouncilSeatLine[] }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 4 }}>
      {seats.map((seat) => (
        // The company goes under the model rather than cut its thinking short.
        <View
          key={seat.key}
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: 8,
            rowGap: 2,
            opacity: seat.available ? 1 : 0.5,
          }}
        >
          <Text size={14} color={theme.colors.ink} numberOfLines={1} style={{ flexShrink: 1 }}>
            {seat.line}
          </Text>
          <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
            {seat.provider}
          </Text>
        </View>
      ))}
    </View>
  );
}
