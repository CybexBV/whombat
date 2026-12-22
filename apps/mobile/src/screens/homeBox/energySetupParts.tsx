/** What the energy card and the setup screen share on the phone: the place they read, the chip and a form's fields. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type EnergyField,
  type EnergyForm,
  type EnergyTone,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import type { HomeEnergySetupPlace } from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo } from 'react';
import { Switch, View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { tint } from '../../ui/glanceColors';
import { Segmented } from '../../ui/Segmented';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { useHomeScreenInSight } from './useHomeScreenInSight';

/** The version is kept on a short drop, so the card doesn't vanish while the phone reconnects. */
export function useEnergySetupPlace(o: HomeViewOptions): HomeEnergySetupPlace {
  const scope = useHomeBoxScope();
  const inSight = useHomeScreenInSight();
  const state = scope?.state;
  return useMemo(
    () => ({
      app: scope?.app ?? null,
      version: state?.phase === 'open' ? state.api : (scope?.version ?? null),
      role: scope?.role ?? null,
      route: state?.phase === 'open' ? state.route : null,
      connected: state?.phase === 'open',
      o,
      inSight,
    }),
    [scope?.app, scope?.version, scope?.role, state, o, inSight],
  );
}

/** Green only for what Home really steers; advice stays quiet. */
export const energyToneColor = (theme: ReturnType<typeof useTheme>, tone: EnergyTone): string =>
  tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.mut;

export function EnergyChip({ text, tone }: { text: string; tone: EnergyTone }) {
  const theme = useTheme();
  const { colors } = theme;
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderStyle: tone === 'advice' ? 'dashed' : 'solid',
        borderColor: tone === 'advice' ? colors.line2 : 'transparent',
        backgroundColor:
          tone === 'ok'
            ? tint(colors.ok, 0.08)
            : tone === 'warn'
              ? tint(colors.warn, 0.09)
              : tone === 'advice'
                ? 'transparent'
                : colors.sf2,
      }}
    >
      <Text
        size={12.5}
        weight={600}
        color={tone === 'ok' ? colors.okText : tone === 'warn' ? colors.warnText : colors.ink2}
      >
        {text}
      </Text>
    </View>
  );
}

export function EnergyDot({ tone }: { tone: EnergyTone }) {
  const { colors } = useTheme();
  const full = tone === 'ok' ? colors.ok : tone === 'warn' ? colors.warn : null;
  return (
    <View
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: full ?? 'transparent',
        borderWidth: full ? 0 : 1.5,
        borderColor: colors.mut,
      }}
    />
  );
}

/** A switch. One that is on while nothing is steered isn't green. */
export function EnergySwitch({
  label,
  on,
  live,
  disabled,
  onChange,
}: {
  label: string;
  on: boolean;
  live: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const theme = useTheme();
  const colors = switchColors(theme, on);
  return (
    <Switch
      accessibilityLabel={label}
      value={on}
      disabled={disabled}
      onValueChange={onChange}
      trackColor={live ? colors.trackColor : { ...colors.trackColor, true: theme.colors.mut }}
      thumbColor={colors.thumbColor}
      style={{ minHeight: 44 }}
    />
  );
}

export function EnergyLink({
  text,
  onPress,
  expanded,
}: {
  text: string;
  onPress: () => void;
  expanded?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={text}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      feedback="wash"
      ringRadius={8}
      onPress={onPress}
      style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
    >
      <Text size={14} weight={600} lh={1.4} color={theme.colors.brand}>
        {text}
      </Text>
    </Touchable>
  );
}

export function EnergySmall({
  children,
  color,
  live = false,
}: {
  children: ReactNode;
  color?: string;
  /** Said aloud when it changes. */
  live?: boolean;
}) {
  const theme = useTheme();
  return (
    <Text
      size={13.5}
      lh={1.45}
      color={color ?? theme.colors.mut}
      {...(live && { accessibilityLiveRegion: 'polite' as const })}
    >
      {children}
    </Text>
  );
}

/** One question. Nothing is filled in beforehand; what Home thinks stands under it, one tap to take it over. */
export function EnergyFieldRow({
  field,
  form,
  onChange,
  guess = null,
  wrong,
  locale,
}: {
  field: EnergyField;
  form: EnergyForm;
  onChange: (key: string, value: string) => void;
  guess?: { value: string; label: string } | null;
  wrong: string | null;
  locale: string | null | undefined;
}) {
  const theme = useTheme();
  const value = form[field.key] ?? '';
  const set = (next: string) => onChange(field.key, next);
  return (
    <View style={{ gap: 8 }}>
      {field.kind === 'choice' ? (
        <View style={{ gap: 6 }}>
          <Text size={13} weight={500} color={theme.colors.ink2}>
            {field.label}
          </Text>
          <Segmented label={field.label} options={field.choices} value={value} onChange={set} lines={2} />
          {wrong ? <EnergySmall color={theme.colors.bad}>{wrong}</EnergySmall> : null}
          {field.hint ? <EnergySmall>{field.hint}</EnergySmall> : null}
        </View>
      ) : (
        <FormField
          label={field.unit ? `${field.label} (${field.unit})` : field.label}
          value={value}
          onChangeText={set}
          error={wrong}
          hint={field.hint}
          keyboardType={field.kind === 'time' ? 'numbers-and-punctuation' : 'decimal-pad'}
          placeholder={field.kind === 'time' ? '07:00' : homeEnergySetupWords(locale).equipment.notYet}
        />
      )}
      {field.taps.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {field.taps.map((n) => {
            const on = value === String(n);
            return (
              <Touchable
                key={n}
                accessibilityRole="button"
                accessibilityLabel={`${field.label}: ${n} ${field.unit}`}
                accessibilityState={{ selected: on }}
                feedback={on ? 'none' : 'wash'}
                ringRadius={22}
                onPress={() => set(String(n))}
                style={{
                  minWidth: 58,
                  minHeight: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 22,
                  borderWidth: 1,
                  borderColor: on ? theme.colors.btn : theme.colors.line2,
                  backgroundColor: on ? theme.colors.btn : 'transparent',
                }}
              >
                <Text size={13.5} weight={500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
                  {`${n} ${field.unit}`}
                </Text>
              </Touchable>
            );
          })}
        </View>
      ) : null}
      {guess ? <EnergyLink text={guess.label} onPress={() => set(guess.value)} /> : null}
    </View>
  );
}
