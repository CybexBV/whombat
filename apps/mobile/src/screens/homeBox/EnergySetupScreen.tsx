/**
 * What Home may do with the home's energy, on the phone (Home API 2.56). On top, in one look: what Home does by itself,
 * what it only gives advice about and the one thing to do next. Under it the equipment, the home's limits, whether the
 * readings and devices are right, and what Home may do. A home nobody set up yet is taken through the parts one at a
 * time; nothing is ever filled in beforehand. Words and rules are the web's (`@whombat/client/home-box-app`).
 */
import { type HomeViewOptions, homeDay } from '@whombat/client/home-box';
import {
  ENERGY_PARTS,
  type EnergyPart,
  type EnergyPlace,
  type EnergySetup,
  type EnergySetupView,
  homeDiscoverySpoken,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import {
  type HomeEnergySetupPlace,
  type HomeEnergySetupState,
  useEnergyLimitsForm,
  useHomeEnergyNow,
  useHomeEnergySetup,
  useHomePlace,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { type HomeBoxHere, useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Button } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { type EnergySettingsPage, EnergySettingsSheet } from './EnergyPeriod';
import { EnergyProblems } from './EnergyProblems';
import {
  EnergyChip,
  EnergyDot,
  EnergyLink,
  EnergySmall,
  EnergySwitch,
  useEnergySetupPlace,
} from './energySetupParts';
import { EnergyAnchors, type EnergyPartProps } from './energySetupPlaces';
import { CheckPart, EquipmentPart, FunctionsPart, LimitsPart } from './energySetupSections';
import { HOME_SIDE, HomeCard, HomeTitle } from './parts';

export function EnergySetupPage({ box, unit, back }: { box: string; unit?: string; back?: string }) {
  const { rawLocale } = useI18n();
  const scope = useHomeBoxScope();
  const navigation = useAppNavigation();
  const spoken = scope?.state.phase === 'open' && homeDiscoverySpoken(scope.state.api);
  const timeZone = useHomePlace(scope?.app ?? null, spoken === true).data?.timeZone;
  const o = useMemo<HomeViewOptions>(
    () => (timeZone ? { locale: rawLocale, timeZone } : { locale: rawLocale }),
    [rawLocale, timeZone],
  );
  const w = homeEnergySetupWords(o.locale);
  const place = useEnergySetupPlace(o);
  const old = place.version !== null && place.version !== undefined && !homeEnergySetupSpoken(place.version);
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBox', { box, tab: 'energy' });
  return (
    <Screen>
      <BackBar label={back ?? w.back} onPress={goBack} />
      {scope && !old ? <Setup key={box} scope={scope} place={place} o={o} unit={unit ?? null} /> : null}
    </Screen>
  );
}

function Setup({
  scope,
  place,
  o,
  unit,
}: {
  scope: HomeBoxHere;
  place: HomeEnergySetupPlace;
  o: HomeViewOptions;
  unit: string | null;
}) {
  const theme = useTheme();
  const w = homeEnergySetupWords(o.locale);
  const state = useHomeEnergySetup(place);
  const bottomRoom = useBottomRoom();
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const { setup, view } = state;
  const member = place.role !== null && place.role !== 'owner' && place.role !== 'admin';
  return (
    <ScrollView
      ref={scroll}
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={64}
      onScroll={(e) => {
        offset.current = e.nativeEvent.contentOffset.y;
      }}
      contentContainerStyle={{
        paddingHorizontal: HOME_SIDE,
        paddingTop: 6,
        paddingBottom: 28 + bottomRoom,
        gap: 16,
      }}
    >
      <View style={{ gap: 6 }}>
        <HomeTitle title={w.title} small />
        {view ? (
          <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
            {homeEnergySetupWords(o.locale, view.advice).intro}
          </Text>
        ) : null}
        {view?.advice ? (
          <View
            testID="energy-later"
            style={{
              marginTop: 6,
              paddingHorizontal: 14,
              paddingVertical: 11,
              borderRadius: 12,
              borderWidth: 1,
              borderStyle: 'dashed',
              borderColor: theme.colors.line2,
            }}
          >
            <EnergySmall color={theme.colors.ink2}>{w.advice.later}</EnergySmall>
          </View>
        ) : null}
      </View>
      {member ? (
        <EnergySmall>{w.askOwner}</EnergySmall>
      ) : state.failed ? (
        <View style={{ gap: 10 }}>
          <EnergySmall color={theme.colors.warnText} live>
            {state.failed}
          </EnergySmall>
          <Button label={w.again} variant="secondary" onPress={() => void state.read.refetch()} />
        </View>
      ) : setup && view ? (
        <Parts
          scope={scope}
          place={place}
          state={state}
          setup={setup}
          view={view}
          o={o}
          unit={unit}
          scrollTo={(y) => scroll.current?.scrollTo({ y: Math.max(0, y), animated: true })}
          offset={() => offset.current}
        />
      ) : (
        <EnergySmall live>{w.loading}</EnergySmall>
      )}
    </ScrollView>
  );
}

/** Under the back bar, so what someone was sent to isn't at the very edge. */
const TOP_ROOM = 120;

function Parts({
  scope,
  place,
  state,
  setup,
  view,
  o,
  unit,
  scrollTo,
  offset,
}: {
  scope: HomeBoxHere;
  place: HomeEnergySetupPlace;
  state: HomeEnergySetupState;
  setup: EnergySetup;
  view: EnergySetupView;
  o: HomeViewOptions;
  unit: string | null;
  scrollTo: (y: number) => void;
  offset: () => number;
}) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const navigation = useAppNavigation();
  const theme = useTheme();
  const anchors = useMemo(() => new EnergyAnchors(), []);
  const [target, setTarget] = useState<EnergyPlace | null>(() =>
    unit ? { part: 'equipment', unit, field: null } : null,
  );
  const [contract, setContract] = useState<EnergySettingsPage | null>(null);
  const limits = useEnergyLimitsForm(state, setup, o);
  const { guided } = state;

  const go = (to: EnergyPlace) => {
    if (to.part === 'contract') return setContract('contract');
    if (to.part === 'permissions')
      return navigation.navigate('HomeBoxSettings', { box: scope.box, back: w.title, section: 'connectors' });
    state.show(to.part);
    setTarget({ ...to });
  };
  // The part and the unit open first; then the place exists to scroll to.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new target scrolls, not a new way to
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(() => {
      anchors.find(target)?.measureInWindow?.((_x, y) => scrollTo(offset() + y - TOP_ROOM));
    }, 150);
    return () => clearTimeout(timer);
  }, [target]);
  const shown = useRef(guided);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each step of a first setup starts at its top
  useEffect(() => {
    if (shown.current === guided) return;
    shown.current = guided;
    scrollTo(0);
  }, [guided]);

  // The screen says at a device itself what is wrong with it; the rest stands on top.
  const problems = useHomeEnergyNow(place).view?.problems.filter((p) => !p.atDevice) ?? [];
  const props: EnergyPartProps = { place, state, setup, view, o, go, anchors };
  // A part that isn't on the screen stays, with what someone typed in it.
  const part = (name: EnergyPart, body: ReactNode) => (
    <View key={name} style={guided !== null && guided !== name ? { display: 'none' } : { gap: 12 }}>
      {body}
    </View>
  );
  const top = <Top {...props} />;
  return (
    <>
      {problems.length ? (
        <View>
          <EnergyProblems problems={problems} place={place} o={o} />
        </View>
      ) : null}
      {guided ? null : top}
      {part(
        'equipment',
        <EquipmentPart {...props} target={target?.part === 'equipment' ? target.unit : null} />,
      )}
      {part('limits', <LimitsPart {...props} form={limits} />)}
      {part(
        'check',
        <CheckPart
          {...props}
          shown={guided === null || guided === 'check'}
          target={target?.part === 'check' ? target.unit : null}
        />,
      )}
      {part('functions', <FunctionsPart {...props} />)}
      {guided === 'functions' ? top : null}
      {guided ? (
        <View style={{ gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <EnergySmall>{`${state.step} / ${ENERGY_PARTS.length}`}</EnergySmall>
          <Button
            size="lg"
            label={guided === 'functions' ? w.done : w.next}
            busy={state.busy}
            // What was filled in on this step is kept before the next one.
            onPress={() => (guided === 'limits' && limits.changed ? limits.save(state.next) : state.next())}
          />
          {state.back ? <Button variant="secondary" label={w.previous} onPress={state.back} /> : null}
        </View>
      ) : null}
      <EnergySettingsSheet
        app={scope.app}
        o={o}
        prices={{ scope, today: homeDay(o) }}
        page={contract}
        setPage={setContract}
      />
    </>
  );
}

/** The switch for all of it, and what Home does, what it only advises and what is next. */
function Top({ place, setup, view, state, o, go }: EnergyPartProps) {
  const theme = useTheme();
  const { colors } = theme;
  const navigation = useAppNavigation();
  const scope = useHomeBoxScope();
  const w = homeEnergySetupWords(o.locale, view.advice);
  const { does, advises, next } = view.glance;
  const { advice } = view;
  // What someone gets for setting it up: the advice as it is right now.
  const now = useHomeEnergyNow(place).view;
  const preview = now?.advice.slice(0, 3) ?? [];
  // Off isn't the whole story while something Home switched on wasn't seen off.
  const sub = (!setup.on && now?.problems.some((p) => p.stop) && now.sub) || view.state.sub;
  const problem = state.problem?.at === 'on' ? state.problem.text : null;
  const rule = setup.rule;
  const line = {
    gap: 3,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  };
  const turn = (on: boolean) => {
    if (on) return state.turn(true);
    Alert.alert(view.switch, w.turnOff, [
      { text: w.cancel, style: 'cancel' },
      { text: w.turnOffNow, onPress: () => state.turn(false) },
    ]);
  };
  return (
    <HomeCard>
      <View style={{ gap: 8, padding: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text size={15.5} weight={700} lh={1.35} style={{ flex: 1 }}>
            {view.switch}
          </Text>
          {!rule && view.owner ? (
            <EnergySwitch
              label={view.switch}
              on={setup.on}
              live={!advice}
              disabled={state.busy}
              onChange={turn}
            />
          ) : null}
        </View>
        <View style={{ alignItems: 'flex-start' }}>
          <EnergyChip text={view.state.word} tone={view.state.tone} />
        </View>
        <EnergySmall>{rule ? w.byRule : sub}</EnergySmall>
        {problem ? (
          <EnergySmall color={colors.bad} live>
            {problem}
          </EnergySmall>
        ) : null}
        {rule ? (
          <Button
            variant="secondary"
            label={w.openRule}
            onPress={() =>
              navigation.navigate('HomeRule', { rule, back: w.title, ...(scope && { homeBox: scope.box }) })
            }
          />
        ) : null}
      </View>
      {does ? (
        <View style={line} testID="energy-does">
          <GlanceHead tone={does.names.length ? 'ok' : 'plain'} text={w.glance.does} />
          <Text size={14.5} lh={1.45} color={does.names.length ? colors.ink : colors.mut}>
            {does.names.length ? does.names.join(', ') : does.none}
          </Text>
        </View>
      ) : null}
      {advice && setup.on ? (
        <View style={line} testID="energy-preview">
          <GlanceHead tone="advice" text={w.preview} />
          {preview.map((r) => (
            <View key={r.key} accessible>
              <Text size={14.5} lh={1.45}>
                {[r.title, r.detail].filter(Boolean).join(' · ')}
              </Text>
              {r.why ? <EnergySmall>{r.why}</EnergySmall> : null}
            </View>
          ))}
          {preview.length ? null : <EnergySmall>{w.previewEmpty}</EnergySmall>}
        </View>
      ) : null}
      {advises.length ? (
        <View style={line} testID="energy-advises">
          <GlanceHead tone="advice" text={w.glance.advises} />
          <Text size={14.5} lh={1.45}>
            {advises.join(', ')}
          </Text>
          <EnergySmall>{w.glance.advisesSub}</EnergySmall>
        </View>
      ) : null}
      <View style={[line, next ? { backgroundColor: colors.sel } : null]} testID="energy-next">
        <GlanceHead tone={next ? 'warn' : 'ok'} text={w.glance.next} />
        {next && !next.owners ? (
          <EnergyLink text={next.text} onPress={() => go(next.place)} />
        ) : (
          <>
            <Text size={14.5} lh={1.45}>
              {next?.text ?? w.glance.complete}
            </Text>
            {next ? <EnergySmall>{w.glance.ownerDoes}</EnergySmall> : null}
          </>
        )}
      </View>
    </HomeCard>
  );
}

function GlanceHead({ tone, text }: { tone: 'ok' | 'plain' | 'advice' | 'warn'; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <EnergyDot tone={tone} />
      <Text size={13.5} weight={600} color={theme.colors.ink2}>
        {text}
      </Text>
    </View>
  );
}
