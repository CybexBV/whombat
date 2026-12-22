/**
 * What is wrong with what Home does (`energy.now`), on the phone's card and setup screen, also while it is off:
 * something Home switched on and never saw stop may still be on then. The owner says here that they switched it off.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type EnergyNowProblem, fillWords, homeEnergySetupWords } from '@whombat/client/home-box-app';
import { type HomeEnergySetupPlace, useEnergySwitchedOff } from '@whombat/client/home-box-app/react';
import { Alert, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { TriangleAlert } from '../../ui/icons';
import { Button } from '../../ui/primitives';

export function EnergyProblems({
  problems,
  place,
  o,
  side = 0,
}: {
  problems: readonly EnergyNowProblem[];
  place: HomeEnergySetupPlace;
  o: HomeViewOptions;
  side?: number;
}) {
  const { colors } = useTheme();
  const stopped = useEnergySwitchedOff(place);
  return problems.map((p) => (
    <View
      key={p.key}
      style={{
        gap: 10,
        marginHorizontal: side,
        marginBottom: 12,
        padding: 12,
        borderRadius: 10,
        backgroundColor: tint(colors.warn, 0.09),
      }}
    >
      <View accessible accessibilityRole="alert" style={{ flexDirection: 'row', gap: 10 }}>
        <TriangleAlert size={17} color={colors.warnText} strokeWidth={1.75} />
        <Text size={14} lh={1.45} style={{ flex: 1 }}>
          {p.text}
        </Text>
      </View>
      {p.stop && stopped.may ? <SwitchedOff stop={p.stop} stopped={stopped} o={o} /> : null}
    </View>
  ));
}

/** The owner's word that they switched it off themselves, asked once: Home then stops trying. */
function SwitchedOff({
  stop,
  stopped,
  o,
}: {
  stop: { device: string; name: string };
  stopped: ReturnType<typeof useEnergySwitchedOff>;
  o: HomeViewOptions;
}) {
  const w = homeEnergySetupWords(o.locale);
  const { button, ask } = w.now.switchedOff;
  return (
    <>
      <Button
        variant="secondary"
        wrap
        label={button}
        accessibilityLabel={`${button}: ${stop.name}`}
        busy={stopped.busy === stop.device}
        disabled={stopped.busy !== null}
        onPress={() =>
          Alert.alert(stop.name, fillWords(ask, { name: stop.name }), [
            { text: w.cancel, style: 'cancel' },
            { text: button, onPress: () => stopped.say(stop) },
          ])
        }
      />
      {stopped.problem?.device === stop.device ? (
        <Text size={14} lh={1.45} accessibilityLiveRegion="polite">
          {stopped.problem.text}
        </Text>
      ) : null}
    </>
  );
}
