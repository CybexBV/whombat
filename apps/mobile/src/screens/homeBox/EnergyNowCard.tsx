/**
 * “What Home does now” on the phone's Energy tab (Home API 2.56): what Home does by itself and why, apart from what it
 * would do where it only gives advice, the main fuse, and for who may set it up the one thing that is missing.
 */
import type { HomeTarget, HomeViewOptions } from '@whombat/client/home-box';
import {
  type EnergyDoingRow,
  fillWords,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import { useEnergySwitchedOff, useHomeEnergyNow } from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { ChevronRight, TriangleAlert, Zap } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { type ChargerOpen, ChargerSheet } from './dashboards/ChargerSheet';
import { useChargerPlace } from './dashboards/chargerParts';
import { EnergyChip, EnergyDot, EnergyLink, EnergySmall, useEnergySetupPlace } from './energySetupParts';
import { HomeCard, HomeCardHead } from './parts';

const ROWS = 4;
const EARLIER = 3;
const SIDE = 16;

export function EnergyNowCard({
  o,
  back,
  open,
}: {
  o: HomeViewOptions;
  /** The page a device or the setup goes back to. */
  back: string;
  open: (to: HomeTarget) => void;
}) {
  const scope = useHomeBoxScope();
  const place = useEnergySetupPlace(o);
  const state = useHomeEnergyNow(place);
  const chargers = useChargerPlace(o, !!scope?.role);
  const navigation = useAppNavigation();
  const theme = useTheme();
  const { colors } = theme;
  const [all, setAll] = useState(false);
  const [charger, setCharger] = useState<ChargerOpen | null>(null);
  const stopped = useEnergySwitchedOff(place);
  // The words follow what goes on; before anything is set up they promise nothing.
  const w = homeEnergySetupWords(
    o.locale,
    state.view?.onlyAdvice || (state.now?.state === 'off' && state.advice),
  );
  if (!scope || !homeEnergySetupSpoken(place.version)) return null;
  if (state.failed)
    return (
      <HomeCard>
        <View style={{ padding: SIDE }}>
          <EnergySmall color={colors.warnText} live>
            {state.failed}
          </EnergySmall>
        </View>
      </HomeCard>
    );
  const { view, now, manages, owner, fresh, next } = state;
  if (!view || !now) return null;
  const setUp = () => navigation.navigate('HomeEnergySetup', { box: scope.box, back });
  const off = now.state === 'off';
  const head = (
    <HomeCardHead
      icon={Zap}
      title={off && fresh ? w.title : w.now.title}
      right={<EnergyChip text={view.state.word} tone={view.state.tone} />}
    />
  );
  if (off)
    return (
      <HomeCard>
        {head}
        <View style={{ paddingHorizontal: SIDE, paddingBottom: SIDE, gap: 10 }}>
          <Text size={14.5} lh={1.5} color={colors.ink2}>
            {fresh ? w.intro : w.stateSub.off}
            {fresh && state.advice ? ` ${w.advice.later}` : null}
          </Text>
          {owner ? (
            fresh ? (
              <EnergySmall>{w.startSub}</EnergySmall>
            ) : null
          ) : (
            <EnergySmall>{w.askOwner}</EnergySmall>
          )}
          <Button
            label={owner && fresh ? w.start : w.open}
            variant={owner && fresh ? 'primary' : 'secondary'}
            onPress={setUp}
          />
        </View>
      </HomeCard>
    );
  const live = all ? view.live : view.live.slice(0, ROWS);
  const advice = all ? view.advice : view.advice.slice(0, Math.max(1, ROWS - live.length));
  const earlier = all ? view.earlier : view.earlier.slice(0, EARLIER);
  const rest =
    view.live.length +
    view.advice.length +
    view.earlier.length -
    live.length -
    advice.length -
    earlier.length;
  const press = (row: EnergyDoingRow) => {
    const { device } = row;
    if (!device) return undefined;
    return row.charger ? () => setCharger({ device }) : () => open({ kind: 'device', device });
  };
  return (
    <HomeCard>
      {head}
      {view.problems.map((p) => (
        <View
          key={p.key}
          style={{
            gap: 10,
            marginHorizontal: SIDE,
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
      ))}
      {view.sub && view.problems.length === 0 ? (
        <View style={{ paddingHorizontal: SIDE, paddingBottom: 12 }}>
          <EnergySmall>{view.sub}</EnergySmall>
        </View>
      ) : null}
      {live.map((r) => (
        <Doing key={r.key} row={r} side={SIDE} onPress={press(r)} />
      ))}
      {advice.length ? (
        <View
          testID="energy-advice"
          style={{
            marginHorizontal: SIDE,
            marginTop: 4,
            marginBottom: 14,
            borderRadius: 12,
            borderWidth: 1,
            borderStyle: 'dashed',
            borderColor: colors.line2,
          }}
        >
          <View style={{ paddingHorizontal: 12, paddingVertical: 11 }}>
            <EnergySmall color={colors.ink2}>{w.now.rehearsal}</EnergySmall>
          </View>
          {advice.map((r) => (
            <Doing key={r.key} row={r} side={12} onPress={press(r)} />
          ))}
        </View>
      ) : null}
      {view.nothing ? (
        <View style={{ paddingHorizontal: SIDE, paddingBottom: 12 }}>
          <EnergySmall>{w.now.nothing}</EnergySmall>
        </View>
      ) : null}
      {view.fuse ? (
        <View style={{ gap: 8, padding: SIDE, borderTopWidth: 1, borderTopColor: colors.line }}>
          <Text size={14} color={colors.ink2}>
            <Text size={14} weight={600}>
              {w.now.fuse}
            </Text>
            {' · '}
            <Text size={14} color={view.fuse.tone === 'warn' ? colors.warnText : colors.ink2}>
              {view.fuse.word}
            </Text>
          </Text>
          {view.fuse.phases.map((p) => (
            <View key={p.line} accessible accessibilityLabel={p.text} style={{ gap: 4 }}>
              <EnergySmall color={colors.ink2}>{p.text}</EnergySmall>
              <View style={{ height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.sf2 }}>
                <View
                  style={{
                    height: 6,
                    borderRadius: 3,
                    width: `${p.share}%`,
                    backgroundColor: p.tone === 'warn' ? colors.warn : colors.ink2,
                  }}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {earlier.length ? (
        <View
          style={{
            gap: 7,
            paddingHorizontal: SIDE,
            paddingVertical: 12,
            borderTopWidth: 1,
            borderTopColor: colors.line,
          }}
        >
          <Text size={12.5} weight={600} color={colors.mut} accessibilityRole="header">
            {w.now.earlier}
          </Text>
          {earlier.map((r) => (
            <View key={r.key} accessible style={{ flexDirection: 'row', gap: 12 }}>
              <Text size={12.5} mono lh={1.55} color={colors.mut}>
                {r.time}
              </Text>
              <Text size={13.5} lh={1.45} color={colors.ink2} style={{ flex: 1 }}>
                {r.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {rest > 0 || all ? (
        <View style={{ paddingHorizontal: SIDE }}>
          <EnergyLink text={all ? w.fewer : w.more(rest)} expanded={all} onPress={() => setAll((v) => !v)} />
        </View>
      ) : null}
      {manages ? (
        <View style={{ gap: 10, padding: SIDE, borderTopWidth: 1, borderTopColor: colors.line }}>
          {next ? (
            <View accessible style={{ gap: 1 }}>
              <EnergySmall>{w.glance.next}</EnergySmall>
              <Text size={14.5} weight={600} lh={1.4}>
                {next.text}
              </Text>
            </View>
          ) : null}
          <Button label={w.open} variant="secondary" onPress={setUp} />
        </View>
      ) : null}
      <ChargerSheet place={chargers} opened={charger} back={back} onClose={() => setCharger(null)} />
    </HomeCard>
  );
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

function Doing({
  row,
  side,
  onPress,
}: {
  row: EnergyDoingRow;
  side: number;
  onPress: (() => void) | undefined;
}) {
  const { colors } = useTheme();
  const style = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: side,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  };
  const inside = (
    <>
      <EnergyDot tone={row.tone} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          size={14.5}
          weight={row.tone === 'advice' ? 500 : 600}
          lh={1.35}
          color={row.tone === 'advice' ? colors.ink2 : colors.ink}
        >
          {row.title}
        </Text>
        {row.why ? <EnergySmall>{row.why}</EnergySmall> : null}
      </View>
      {row.detail ? (
        <Text size={13} color={colors.ink2} style={{ maxWidth: '40%', textAlign: 'right' }}>
          {row.detail}
        </Text>
      ) : null}
      {onPress ? <ChevronRight size={17} color={colors.mut} strokeWidth={1.75} /> : null}
    </>
  );
  const spoken = [row.title, row.why, row.detail].filter(Boolean).join(', ');
  return onPress ? (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      feedback="wash"
      onPress={onPress}
      style={style}
    >
      {inside}
    </Touchable>
  ) : (
    <View accessible accessibilityLabel={spoken} style={style}>
      {inside}
    </View>
  );
}
