/** The resident's forecast and the owner's choice to use it for scheduling. */
import { useHomeEnergyPlan } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BatteryMedium, Car, Droplet, Fan, RefreshCw, Thermometer } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { EnergyLink, EnergySmall } from './energySetupParts';
import { HomeCard, HomeCardHead, HomeIconTile } from './parts';
import { useHomeScreenInSight } from './useHomeScreenInSight';

const icons = { ev: Car, battery: BatteryMedium, hot_water: Droplet, heating: Thermometer, cooling: Fan };

export function EnergyPlan({ scope, locale }: { scope: HomeBoxHere; locale?: string | null }) {
  const plan = useHomeEnergyPlan(scope, locale, useHomeScreenInSight());
  const { colors, radii } = useTheme();
  if (!plan) return null;
  const { words: w, view, warning, rows, dispatch } = plan;
  const costs = view?.costs;
  const line = { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12 };
  return (
    <HomeCard>
      <HomeCardHead
        title={w.title}
        sub={view?.horizon}
        right={
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.refresh}
            accessibilityState={{ busy: plan.refreshing, disabled: plan.refreshing }}
            disabled={plan.refreshing}
            onPress={plan.refresh}
            feedback="wash"
            ringRadius={radii.button}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <RefreshCw size={18} color={plan.refreshing ? colors.mut : colors.brand} />
          </Touchable>
        }
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }} testID="energy-plan">
        {warning ? (
          <EnergySmall color={colors.warnText} live>
            {warning}
          </EnergySmall>
        ) : null}
        {!view && !warning ? <EnergySmall live>{w.loading}</EnergySmall> : null}
        {view ? (
          <View style={{ ...line, gap: 8 }}>
            {view.state !== 'ready' ? (
              <Text weight={600} color={colors.warnText}>
                {view.state === 'limited' ? w.limited : w.unavailable}
              </Text>
            ) : null}
            {costs ? (
              <>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, columnGap: 24 }}>
                  <View accessible>
                    <EnergySmall>{w.planned}</EnergySmall>
                    <Text size={22} weight={700} tracking={-0.02}>
                      {costs.planned}
                    </Text>
                  </View>
                  <View accessible>
                    <EnergySmall>{w.baseline}</EnergySmall>
                    <Text size={22} weight={500} tracking={-0.02} color={colors.ink2}>
                      {costs.baseline}
                    </Text>
                  </View>
                </View>
                <Text size={14.5} weight={600} color={costs.higher ? colors.warnText : colors.ink}>
                  {costs.difference}
                </Text>
              </>
            ) : null}
            {view.reasons.map((reason) => (
              <Text key={reason} size={14.5} lh={1.45} color={colors.ink2}>
                {reason}
              </Text>
            ))}
            {costs ? <EnergySmall>{w.forecast}</EnergySmall> : null}
            {costs && !rows.length ? <EnergySmall>{w.empty}</EnergySmall> : null}
          </View>
        ) : null}
        {rows.map((row) => (
          <View key={row.key} style={{ ...line, gap: 8 }}>
            {row.day ? (
              <Text mono size={12.5} weight={500} color={colors.mut} accessibilityRole="header">
                {row.day}
              </Text>
            ) : null}
            <View accessible style={{ flexDirection: 'row', gap: 10 }}>
              <HomeIconTile icon={icons[row.kind]} size={32} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text size={15} weight={600} lh={1.35}>
                  {row.title}
                </Text>
                <Text size={12.5} mono lh={1.45} color={colors.ink2}>
                  {[row.range, row.power].filter(Boolean).join(' · ')}
                </Text>
                <EnergySmall>{row.reason}</EnergySmall>
              </View>
            </View>
          </View>
        ))}
        {plan.toggle ? (
          <EnergyLink text={plan.toggle} expanded={plan.expanded} onPress={plan.toggleRows} />
        ) : null}
        {dispatch ? (
          <View style={{ ...line, gap: 8 }}>
            <Text size={15} weight={600} accessibilityLiveRegion="polite">
              {dispatch.title}
            </Text>
            <EnergySmall>{dispatch.detail}</EnergySmall>
            {dispatch.note ? (
              <EnergySmall live color={colors.warnText}>
                {dispatch.note}
              </EnergySmall>
            ) : null}
            {dispatch.action ? (
              <Button wrap variant="secondary" label={dispatch.action} onPress={dispatch.review} />
            ) : null}
            {dispatch.question ? (
              <View style={{ gap: 10, padding: 12, borderRadius: radii.button, backgroundColor: colors.sf2 }}>
                <Text weight={600} accessibilityRole="header" accessibilityLiveRegion="polite">
                  {dispatch.question}
                </Text>
                <Text size={14.5} lh={1.45}>
                  {dispatch.effect}
                </Text>
                {dispatch.risk ? (
                  <Text size={14.5} lh={1.45} color={colors.warnText}>
                    {dispatch.risk}
                  </Text>
                ) : null}
                <Button wrap variant="secondary" label={w.cancel} onPress={dispatch.cancel} />
                <Button wrap label={dispatch.confirmLabel} onPress={dispatch.confirm} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </HomeCard>
  );
}
