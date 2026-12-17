/**
 * A dashboard's light while the home moves from Home Assistant (Home API 2.22), for the owner: one Home reaches only
 * through Home Assistant has this card in place of its own (sections.tsx), never a switch that guesses its state.
 */
import type { homeMoveInLight } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { useMobileT } from '../../../i18n';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { BrandMark } from '../../../ui/BrandMark';
import { Lightbulb } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { Aic, DashCard, DashDimmer } from './parts';
import type { DashCtx } from './sections';

/**
 * A light Home reaches only through Home Assistant while the home moves (2.22): how it goes (or why it can't), its last
 * reading with where and when it came from, and On and Off as two buttons, since nothing watches Home Assistant for
 * its state now; its brightness where Home may set it. Lit only when its last reading said on: no reading is unknown.
 */
export function MoveInLightCard({
  moved,
  known,
  ctx,
}: {
  moved: NonNullable<ReturnType<typeof homeMoveInLight>>;
  known: boolean;
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const l = moved.light;
  const lit = known && l.on;
  const label = l.room ? `${l.name}, ${l.room}` : l.name;
  const sending = ctx.press?.key === l.key && ctx.press.state === 'sending';
  const target = l.switch;
  const set = (on: boolean) => target && ctx.act(l.key, { kind: 'control', target, value: on });
  const button = (on: boolean) => (
    <Touchable
      key={on ? 'on' : 'off'}
      accessibilityRole="button"
      accessibilityLabel={t(on ? 'homeMoveIn.light.onLabel' : 'homeMoveIn.light.offLabel', { name: label })}
      accessibilityState={{ disabled: ctx.still || !target || sending, busy: sending }}
      disabled={ctx.still || !target || sending}
      onPress={() => set(on)}
      feedback="wash"
      ringRadius={10}
      testID={`dash-move-${on ? 'on' : 'off'}-${l.key}`}
      style={{
        flex: 1,
        minHeight: 44,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: ctx.still || !target ? 0.45 : 1,
      }}
    >
      <Text size={14} weight={600}>
        {t(on ? 'homeMoveIn.light.on' : 'homeMoveIn.light.off')}
      </Text>
    </Touchable>
  );
  return (
    <DashCard lit={lit} style={{ padding: 14, gap: 10 }}>
      <View
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}
        accessible
        accessibilityLabel={[label, l.state, moved.via].join(', ')}
      >
        <Aic icon={Lightbulb} size={34} off={!lit} color={lit ? theme.chart.chart2 : undefined} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600} numberOfLines={1}>
            {l.name}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={2}>
            {l.room ? `${l.room} · ${l.state}` : l.state}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }} testID={`dash-move-via-${l.key}`}>
        {moved.throughHomeAssistant ? <BrandMark mark="homeassistant" size={13} /> : null}
        <Text size={12.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
          {moved.via}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>{[button(true), button(false)]}</View>
      {l.dimmable && l.dim ? (
        <DashDimmer
          level={l.level ?? 0}
          on={lit}
          label={ctx.w.room.brightness.replace('{name}', label)}
          disabled={ctx.still || sending}
          onSet={(level) => l.dim && ctx.act(l.key, { kind: 'control', target: l.dim, value: level })}
        />
      ) : null}
    </DashCard>
  );
}
