/**
 * A car charger as one card on the phone, whoever made it: what leads, the drawing and three facts as one button that
 * opens the sheet with this charge, the plan and the past months; how Home charges the car stands under it.
 */
import { type ChargerMode, homeChargerWords } from '@whombat/client/home-box-app';
import { type HomeChargerPlace, useHomeCharger } from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { View } from 'react-native';
import { useTheme } from '../../../theme/theme';
import { ChevronRight } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { HomeCard, HomeSmallButton } from '../parts';
import { useHomeScreenInSight } from '../useHomeScreenInSight';
import { ChargerDrawing } from './ChargerScene';
import { type ChargerOpen, ChargerSheet } from './ChargerSheet';
import {
  ChargerChoiceNote,
  ChargerFacts,
  ChargerHead,
  ChargerLabel,
  ChargerLeadPart,
  ChargerModes,
  chargerSpoken,
} from './chargerParts';
import { DashQuiet } from './parts';

export function ChargerCard({ place, back }: { place: HomeChargerPlace; back: string }) {
  const theme = useTheme();
  const { colors } = theme;
  const state = useHomeCharger(place);
  const [opened, setOpened] = useState<ChargerOpen | null>(null);
  const seen = useHomeScreenInSight();
  const { view, charger, read } = state;
  const w = homeChargerWords(place.o.locale);
  if (!view || !charger) {
    if (read.data) return <DashQuiet text={w.none} />;
    if (!state.failed) return null;
    return (
      <View style={{ gap: 10, alignItems: 'flex-start' }}>
        <DashQuiet text={state.failed} />
        <HomeSmallButton label={w.retry} onPress={() => void read.refetch()} />
      </View>
    );
  }
  const { choice } = view;
  const pick = (mode: ChargerMode) => {
    state.forget();
    if (mode === choice.mode) return;
    // Cheapest needs to know how much and when: the first time, the Plan tab asks.
    if (mode === 'cheapest' && !charger.control.goal) setOpened({ tab: 'plan', choosing: true });
    else state.choose({ mode });
  };
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={chargerSpoken(view)}
        accessibilityHint={view.open}
        feedback="wash"
        ringRadius={16}
        onPress={() => setOpened({})}
        testID={`charger-card-${view.stage}`}
      >
        <View style={{ paddingTop: 16, paddingHorizontal: 16, paddingBottom: 10 }}>
          <ChargerHead view={view} end={<ChevronRight size={18} color={colors.mut} />} />
        </View>
        <View style={{ paddingTop: 4, paddingHorizontal: 16, gap: 14 }}>
          <ChargerLeadPart lead={view.lead} />
          <ChargerDrawing scene={view.scene} still={!seen || opened !== null} />
        </View>
        <ChargerFacts facts={view.facts.slice(0, 3)} columns={3} />
      </Touchable>
      <View
        style={{
          paddingTop: 14,
          paddingHorizontal: 16,
          paddingBottom: 16,
          borderTopWidth: 1,
          borderTopColor: colors.line,
        }}
      >
        {choice.titled ? (
          <View style={{ marginBottom: 7 }}>
            <ChargerLabel text={choice.title} />
          </View>
        ) : null}
        <ChargerModes choice={choice} state={state} onPick={pick} />
        <ChargerChoiceNote wait={choice.wait} error={opened ? null : state.error} />
      </View>
      <ChargerSheet place={place} opened={opened} back={back} onClose={() => setOpened(null)} />
    </HomeCard>
  );
}
