/**
 * Home → Energy's household part on the phone, for a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/,
 * `?view=energy` at 390 px), above today's Energy tab: the car's charging goal and why it can or can't be reached,
 * comfort at home with the room left for heating and cooling, the battery's reserve only when Home reported its charge,
 * the household's electricity prices, and a way to what happened. A missing price, reading or reply stays unknown.
 * A plan is never reported as a result.
 */
import type { HomeBoxApi } from '@whombat/client/home-box';
import { useHomeEnergy } from '@whombat/client/home-box/react';
import { homeHouseholdWords, householdEnergyView } from '@whombat/client/home-box-app';
import { useHomeEnergyTariff } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Car } from '../../ui/icons';
import { useHomeEnergyScope } from './EnergyPeriod';
import { EnergyPlan } from './EnergyPlan';
import { EnergyPricesPart } from './EnergyPrices';
import { type HouseholdBase, useHousehold } from './householdHere';
import {
  HouseholdCard,
  HouseholdMore,
  HouseholdQuiet,
  HouseholdRows,
  HouseholdRowView,
  HouseholdText,
  HouseholdTop,
} from './householdParts';
import { PilotEyebrow } from './roomPilotParts';

export function HouseholdEnergyPart({ base, api }: { base: HouseholdBase; api: HomeBoxApi | null }) {
  const theme = useTheme();
  const w = homeHouseholdWords(base.o.locale);
  const { state, input } = useHousehold(base);
  const energyScope = useHomeEnergyScope();
  // Earlier boxes only know a fixed tariff. It cannot describe the current rate on a dynamic contract.
  const tariff = useHomeEnergyTariff(base.here.app, input !== null && !energyScope?.prices);
  const energy = useHomeEnergy(api, input !== null);
  const battery = energy.data?.now.battery ?? null;
  const view = input
    ? householdEnergyView({
        ...input,
        tariff: tariff.data ? tariff.data.tariff : undefined,
        tariffAsking: tariff.data === undefined && tariff.fetchStatus === 'fetching',
        battery: battery ? { percent: battery.percent } : null,
      })
    : null;
  const c = view?.charging;
  return (
    <View style={{ gap: 14 }}>
      <HouseholdTop base={base} state={state} w={w} stamp={null} />
      {energyScope && state.problem !== 'lost' ? (
        <EnergyPlan key={energyScope.scope.box} scope={energyScope.scope} locale={base.o.locale} />
      ) : null}
      {energyScope?.prices && state.problem !== 'lost' ? (
        <EnergyPricesPart scope={energyScope.scope} o={base.o} />
      ) : null}
      {view && c ? (
        <>
          <HouseholdCard>
            <PilotEyebrow icon={Car} text={w.energy.charging} />
            <Text
              size={23}
              weight={700}
              lh={1.2}
              tracking={-0.02}
              accessibilityRole="header"
              style={{ marginTop: 10, marginBottom: 6 }}
            >
              {c.headline}
            </Text>
            {c.state === 'blocked' ? (
              <>
                <Text size={17} weight={600} lh={1.3} style={{ marginTop: 6 }}>
                  {c.detail}
                </Text>
                {c.reasons.map((reason) => (
                  <HouseholdText key={reason} text={reason} top={6} />
                ))}
              </>
            ) : (
              <HouseholdText text={c.detail} />
            )}
            {c.facts.length ? (
              <View style={{ marginTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
                <HouseholdRows rows={c.facts} />
              </View>
            ) : null}
          </HouseholdCard>
          <HouseholdCard title={w.energy.comfort}>
            {view.comfort.length ? (
              <HouseholdRows rows={view.comfort} />
            ) : view.comfortRest ? null : (
              <HouseholdQuiet text={w.energy.noClimate} />
            )}
            {view.comfortRest ? <HouseholdQuiet text={view.comfortRest} /> : null}
            <HouseholdRowView row={view.headroom} />
            <HouseholdMore
              label={w.act.seeGoals}
              onPress={() => base.go({ kind: 'place', place: 'routines' })}
            />
          </HouseholdCard>
          {battery ? (
            <HouseholdCard title={w.energy.reserve}>
              <HouseholdRowView row={view.reserve} first />
            </HouseholdCard>
          ) : null}
          {!energyScope?.prices ? (
            <HouseholdCard title={w.energy.cost}>
              <Text
                size={23}
                weight={700}
                lh={1.2}
                tracking={-0.02}
                style={{ marginTop: 6, marginBottom: 6 }}
              >
                {view.cost.headline}
              </Text>
              <View style={{ paddingBottom: 10 }}>
                <HouseholdText text={view.cost.detail} />
              </View>
            </HouseholdCard>
          ) : null}
          <HouseholdCard title={w.energy.happened}>
            <HouseholdRowView
              row={{
                glyph: 'history',
                tone: null,
                title: w.energy.happenedRow,
                detail: w.energy.happenedDetail,
                to: { kind: 'place', place: 'activity' },
              }}
              first
              onOpen={base.go}
            />
          </HouseholdCard>
        </>
      ) : null}
    </View>
  );
}
