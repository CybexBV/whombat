/**
 * Settings → Voice and devices → BATTERY on the phone (Whombat battery-care.md): the web's section. On a Whombat whose
 * machine has a battery, the level it stops charging at while plugged in (60 %, 80 % or 100 %) with what it means, and
 * a note under the card when the battery is above it now, the machine holds no level right now or it stops at another
 * level. A machine with only its own battery care has a switch; one with nothing the box can set says so. Nothing
 * elsewhere.
 */

import { type BatteryApi, batteryApi, batteryText } from '@whombat/client';
import { useBattery } from '@whombat/client/react';
import { useMemo } from 'react';
import { Alert, Switch, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Segmented } from '../ui/Segmented';
import { switchColors } from '../ui/switchColors';
import { useManaged } from './context';
import { Card, Note } from './ui';

/** BATTERY over this Whombat's session; nothing in the demo world. */
export function BatterySection() {
  const managed = useManaged();
  const session = managed?.session ?? null;
  const api = useMemo<BatteryApi | null>(() => (session ? batteryApi(session) : null), [session]);
  return <Battery api={api} />;
}

function Battery({ api }: { api: BatteryApi | null }) {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const { view, saving, choose } = useBattery(api, rawLocale);
  if (!view) return null;
  const w = batteryText(rawLocale);
  const shown = saving ?? view.choice;
  const hint =
    saving === null
      ? view.hint
      : view.mode === 'own'
        ? saving < 100
          ? w.careOn
          : w.careOff
        : w.hint(saving);
  const pick = (level: number) => {
    if (level === view.choice || saving !== null) return;
    void choose(level).then((ok) => {
      if (!ok) Alert.alert(tMobile('managed.that-didnt-go-through'), w.failed);
    });
  };
  return (
    <View style={{ gap: 10 }}>
      <Card label={w.section}>
        <View style={{ paddingVertical: 14, paddingHorizontal: 16, gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text size={15} weight={600}>
                {view.title}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {hint}
              </Text>
            </View>
            {view.mode === 'own' ? (
              <Switch
                value={shown < 100}
                disabled={saving !== null}
                onValueChange={(on) => pick(on ? 80 : 100)}
                accessibilityLabel={view.title}
                accessibilityHint={hint}
                accessibilityRole="switch"
                {...switchColors(theme, shown < 100)}
                style={{ minHeight: 44 }}
              />
            ) : null}
          </View>
          {view.mode === 'level' ? (
            <Segmented<string>
              label={view.title}
              disabled={saving !== null}
              value={String(shown)}
              onChange={(v) => pick(Number(v))}
              options={view.levels.map((l) => ({ value: String(l.value), label: l.label }))}
            />
          ) : null}
        </View>
      </Card>
      <Note text={view.note} />
    </View>
  );
}
