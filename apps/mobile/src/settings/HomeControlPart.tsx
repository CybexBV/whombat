/**
 * Whombat Home's Control switch (docs/design-handoff/home-controls/): in a Home box's own settings, for its owner. The
 * Home box names the person itself, so the switch asks no Whombat who they are.
 */
import type { HomeBoxApi } from '@whombat/client/home-box';
import { homeBoxErrorText, homeControlSettingView } from '@whombat/client/home-box';
import { useHomePause, useHomePauseSet } from '@whombat/client/home-box/react';
import { homeMovePausedRow } from '@whombat/client/home-box-app';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { ErrorLine } from '../managed/ui';
import { useWaterPause } from '../screens/homeBox/HomeWaterPause';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { switchColors } from '../ui/switchColors';

/**
 * The owners' Control row, first in the Home box's card (Home API 1.2): a switch, on while control works and off while
 * it is paused, that acts at once both ways without asking (it is the stop for when something goes wrong), with what
 * that means under it. Paused, the row takes the amber of a warning. Paused for Shadow (the move from Home Assistant)
 * says so: turning control on there is the first step of Take over.
 */
export function ControlPart({
  api,
  reachable,
  me,
  first = false,
  rules = false,
}: {
  api: HomeBoxApi | null;
  reachable: boolean;
  /** The name the Home box writes for this person, so a change of their own reads “You …”. */
  me: string | null;
  /** First in its card: no line above it. */
  first?: boolean;
  /** The Home box runs automations (Home API 2.1): the note says Home Assistant runs only those not taken over. */
  rules?: boolean;
}) {
  const { rawLocale } = useI18n();
  const { timeZone, clock } = useBurrowBase();
  const theme = useTheme();
  const pause = useHomePause(api, reachable);
  const pauseSet = useHomePauseSet(api);
  const [problem, setProblem] = useState<string | null>(null);
  const view = homeControlSettingView(pause.data, me, { locale: rawLocale, now: clock(), timeZone, rules });
  const shadow =
    pause.data?.paused && pause.data.reason === 'shadow'
      ? homeMovePausedRow(pause.data, { locale: rawLocale, now: clock(), timeZone })
      : null;
  // While the change goes, the switch stands where it was put.
  const on = pauseSet.isPending && typeof pauseSet.variables === 'boolean' ? !pauseSet.variables : view.on;
  const set = (value: boolean) => {
    setProblem(null);
    pauseSet.mutate(!value, {
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: rawLocale })),
    });
  };
  // While real water runs, a pause first asks to stop it: it would hold back that stop too.
  const water = useWaterPause(() => set(false));
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 13,
        gap: 4,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        backgroundColor: view.on ? theme.colors.sel : tint(theme.colors.warn, 0.09),
      }}
    >
      <Text size={14} weight={600} accessibilityRole="header">
        {view.label}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            <Text size={14} lh={1.5} weight={600} color={theme.colors.ink}>
              {shadow ? shadow.strong : view.lead}
            </Text>
            {` ${shadow ? shadow.text : view.text}`}
          </Text>
          {shadow ? null : (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {view.note}
            </Text>
          )}
        </View>
        <Switch
          value={on}
          onValueChange={(value) => (value ? set(true) : void water.ask())}
          disabled={!api || !reachable || pause.data === undefined}
          accessibilityLabel={view.label}
          accessibilityRole="switch"
          {...switchColors(theme, on)}
          style={{ minHeight: 44 }}
        />
      </View>
      <ErrorLine text={problem} />
      {water.question}
    </View>
  );
}
