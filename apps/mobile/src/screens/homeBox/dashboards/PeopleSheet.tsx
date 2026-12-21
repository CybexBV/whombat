/** What the People sheets share. No position is saved in navigation or in a phone store. */
import { initialsFor, toneFor } from '@whombat/avatars';
import type { DashPeopleRow } from '@whombat/client/home-box-app';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { HumanAvatar } from '../../../avatars/HumanAvatar';
import { DEMO } from '../../../data/config';
import { useHomeDevice } from '../../../homeBoxApp/device';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Check } from '../../../ui/icons';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';

interface Point {
  latitude: number;
  longitude: number;
  accuracyM: number;
}

/**
 * This phone's position, once, for a new household place.
 * An OS permission dialog can take focus. Wait until the same form is back in front before asking for a fix.
 * Dismissing the form, switching sessions or leaving during the fix retires the request, even if it answers late.
 */
export function usePin(available: boolean, eligible: boolean) {
  const device = useHomeDevice();
  const supported = !DEMO && device?.demo === null;
  const enabled = supported && eligible;
  const [pin, setPin] = useState<'asking' | 'granted' | 'denied' | 'locating' | 'error' | Point | null>(null);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = available && enabled;
    if (available && !enabled) setPin(null);
    return () => {
      live.current = false;
    };
  }, [available, enabled]);

  const add = async () => {
    if (!live.current || AppState.currentState !== 'active') return;
    setPin('asking');
    try {
      const location = await import('expo-location');
      if (!live.current || AppState.currentState !== 'active') return setPin('denied');
      const permission = await location.requestForegroundPermissionsAsync();
      setPin(permission.status === 'granted' ? 'granted' : 'denied');
    } catch {
      setPin('denied');
    }
  };

  useEffect(() => {
    if (!available || !enabled) return;
    if (pin === 'denied') setPin('error');
    if (pin === 'granted') setPin('locating');
  }, [pin, available, enabled]);

  useEffect(() => {
    if (pin !== 'locating' || !available || !enabled) return;
    let cancelled = false;
    const finish = (result: Point | 'error') => {
      if (!cancelled && live.current && AppState.currentState === 'active') setPin(result);
      cancelled = true;
      clearTimeout(timer);
    };
    const timer = setTimeout(() => finish('error'), 12000);
    const read = async () => {
      const location = await import('expo-location');
      if (cancelled || !live.current || AppState.currentState !== 'active') return;
      const { coords } = await location.getCurrentPositionAsync({
        accuracy: location.Accuracy.Balanced,
        mayShowUserSettingsDialog: false,
      });
      const { latitude, longitude, accuracy } = coords;
      if (
        accuracy === null ||
        !Number.isFinite(accuracy) ||
        accuracy < 0 ||
        accuracy > 100_000 ||
        !Number.isFinite(latitude) ||
        Math.abs(latitude) > 90 ||
        !Number.isFinite(longitude) ||
        Math.abs(longitude) > 180
      ) {
        finish('error');
        return;
      }
      finish({ latitude, longitude, accuracyM: accuracy });
    };
    void read().catch(() => finish('error'));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pin, available, enabled]);

  return {
    supported,
    point: enabled && pin && typeof pin === 'object' ? pin : null,
    waiting: pin === 'asking' || pin === 'granted' || pin === 'locating',
    permission: pin === 'asking' || pin === 'granted' || pin === 'denied',
    failed: pin === 'error',
    add,
    remove: () => setPin(null),
  };
}

export function Recipient({
  row,
  checked,
  disabled,
  toggle,
}: {
  row: DashPeopleRow;
  checked: boolean;
  disabled: boolean;
  toggle: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      accessibilityLabel={row.name}
      feedback="wash"
      ringRadius={11}
      onPress={toggle}
      style={{
        minHeight: 50,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        backgroundColor: checked ? colors.sel : colors.sf,
        borderWidth: 1,
        borderRadius: 11,
        borderColor: checked ? colors.ink2 : colors.line,
      }}
    >
      <HumanAvatar size={28} tone={toneFor(row.person)} initials={initialsFor(row.name)} />
      <Text size={14.5} weight={500} style={{ flex: 1 }}>
        {row.name}
      </Text>
      <View
        style={{
          width: 20,
          height: 20,
          borderRadius: 6,
          borderWidth: 1.5,
          borderColor: checked ? colors.btn : colors.mut,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: checked ? colors.btn : colors.sf,
        }}
      >
        {checked ? <Check size={14} color={colors.btnfg} strokeWidth={2.5} /> : null}
      </View>
    </Touchable>
  );
}

/** One native sheet for everything the People card opens. */
export function PeopleSheet({
  title,
  busy,
  close,
  children,
}: {
  title: string;
  /** A change on its way must not lose its sheet. */
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet visible label={title} onClose={close} dismissible={!busy} surface="sf">
      <SheetScrollView
        key={title}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 16 }}
      >
        {children}
      </SheetScrollView>
    </Sheet>
  );
}
