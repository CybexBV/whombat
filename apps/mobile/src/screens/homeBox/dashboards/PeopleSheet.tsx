/** A voluntary one-time update. No point, place or audience is saved in navigation or in a phone store. */
import { initialsFor, toneFor } from '@whombat/avatars';
import {
  type DashPeopleDraft,
  type DashPeopleRow,
  dashPeopleCanShare,
  fillWords,
} from '@whombat/client/home-box-app';
import type { useDashPeople } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { HumanAvatar } from '../../../avatars/HumanAvatar';
import { DEMO } from '../../../data/config';
import { useHomeDevice } from '../../../homeBoxApp/device';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField, FormMessage } from '../../../ui/formField';
import { Check, MapPin, X } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Segmented } from '../../../ui/Segmented';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import type { DashCtx } from './sections';

type Point = NonNullable<DashPeopleDraft['point']>;
type Words = DashCtx['w']['people'];
type Data = ReturnType<typeof useDashPeople>;

/**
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

function failureMessage(data: Data, w: Words) {
  if (data.failure === 'not_allowed') return w.notAllowed;
  if (data.failure === 'invalid_input') return w.invalid;
  return data.failure ? w.failed : null;
}

interface SheetProps {
  data: Data;
  w: Words;
  close: () => void;
}

export function StopSharing({ data, w, close }: SheetProps) {
  const [attempted, setAttempted] = useState(false);
  // Clearing hides the check-in immediately. A failed stop must still be visible.
  if (!attempted && !data.locationError && !data.rows.some((row) => row.you && row.location)) return null;
  const stop = async () => {
    if (AppState.currentState !== 'active') return;
    setAttempted(true);
    if (await data.clearLocation()) close();
  };
  return (
    <>
      <Button label={w.stop} variant="secondary" wrap onPress={() => void stop()} disabled={data.pending} />
      <FormMessage text={attempted ? failureMessage(data, w) : null} />
    </>
  );
}

function CurrentLocation({ data, w }: Pick<SheetProps, 'data' | 'w'>) {
  const { colors } = useTheme();
  const options = data.rows.filter((r) => !r.you);
  const mine = data.sharing && !data.locationError ? data.rows.find((r) => r.you)?.location : null;
  const names = options
    .filter((r) => mine?.recipients?.includes(r.person))
    .map((r) => r.name)
    .join(', ');
  return mine || data.locationError ? (
    <View style={{ gap: 9 }}>
      {mine ? (
        <View style={{ gap: 4, padding: 12, borderRadius: 12, backgroundColor: colors.sf2 }}>
          <Text size={14.5} weight={600}>
            {[mine.place ?? w.point, fillWords(w.left, { n: String(mine.remainingMinutes) })].join(' · ')}
          </Text>
          {names ? (
            <Text size={13.5} color={colors.ink2}>
              {fillWords(w.sharedWith, { names })}
            </Text>
          ) : null}
        </View>
      ) : null}
      {data.locationError ? (
        <>
          <FormMessage text={w.locationError} />
          <Button label={w.retry} variant="secondary" onPress={data.refresh} disabled={data.pending} />
        </>
      ) : null}
    </View>
  ) : null;
}

/** Keep one native sheet on iOS when the person's own details lead to the update form. */
export function PeopleSheet({
  data,
  available,
  busy = false,
  w,
  close,
  children,
  title,
}: SheetProps & {
  available: boolean;
  busy?: boolean;
  children: ReactNode;
  title: string;
}) {
  const { colors } = useTheme();
  const [recipients, setRecipients] = useState<string[]>([]);
  const [place, setPlace] = useState('');
  const [minutes, setMinutes] = useState('');
  const [duration, setDuration] = useState<'15' | '60'>('15');
  const [attempt, setAttempt] = useState<'presence' | 'send' | null>(null);
  const [wasSharing, setWasSharing] = useState(data.sharing);
  const options = data.rows.filter((r) => !r.you);
  const pin = usePin(available, data.sharing && !data.locationError && options.length > 0);
  // The presence opt-in refreshes the list. An OS prompt can also take focus before a fix starts.
  const editing = !children;
  const consenting = attempt === 'presence' && !wasSharing && data.status === 'loading';
  useLayoutEffect(() => {
    if (!editing) return;
    if (!available) {
      if (!pin.permission && !consenting) close();
      return;
    }
    if (wasSharing && !data.sharing) close();
    if (attempt === 'presence' && data.sharing && !options.length) close();
    if (data.sharing) setWasSharing(true);
  }, [
    editing,
    available,
    pin.permission,
    consenting,
    data.sharing,
    wasSharing,
    attempt,
    options.length,
    close,
  ]);
  const missing = recipients.some((id) => !options.some((row) => row.person === id));
  useEffect(() => {
    if (available && missing) setRecipients([]);
  }, [available, missing]);
  if (!available && !consenting) return null;
  const draft: DashPeopleDraft = {
    recipients,
    durationMinutes: duration === '15' ? 15 : 60,
    ...(place.trim() && { place: place.trim() }),
    ...(pin.point && { point: pin.point }),
    ...(minutes && { etaMinutes: Number(minutes) }),
  };
  const invalidMinutes =
    !!minutes && (!/^\d+$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 1440);
  const valid = dashPeopleCanShare(draft, data.rows);
  const canSend =
    data.sharing &&
    !data.locationError &&
    !data.pending &&
    !pin.waiting &&
    !missing &&
    !invalidMinutes &&
    valid;
  const failure = failureMessage(data, w);

  const send = async () => {
    if (!canSend || AppState.currentState !== 'active') return;
    setAttempt('send');
    if (await data.setLocation(draft)) close();
  };
  const frame = (content: ReactNode) => (
    <Sheet visible label={title} onClose={close} dismissible={!data.pending && !busy} surface="sf">
      <SheetScrollView
        key={title}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 16 }}
      >
        {content}
      </SheetScrollView>
    </Sheet>
  );
  if (children) return frame(children);
  if (consenting)
    return frame(
      <Text accessibilityLiveRegion="polite" color={colors.mut}>
        {w.loading}
      </Text>,
    );
  const consent = (
    <>
      <Text size={14.5} color={colors.ink2} lh={1.5}>
        {w.presenceNote}
      </Text>
      <FormMessage text={attempt === 'presence' ? failure : null} />
      <Button
        label={w.sharePresence}
        wrap
        busy={data.pending}
        onPress={() => {
          if (AppState.currentState !== 'active') return;
          setAttempt('presence');
          void data.setSharing(true);
        }}
      />
    </>
  );
  const form = (
    <>
      <CurrentLocation data={data} w={w} />
      <StopSharing data={data} w={w} close={close} />
      {data.locationError ? null : options.length === 0 ? (
        <Text size={14} color={colors.ink2} lh={1.45}>
          {w.noRecipients}
        </Text>
      ) : (
        <>
          <Text size={14} color={colors.ink2} lh={1.45}>
            {w.privacy}
          </Text>
          <View style={{ gap: 7 }}>
            <Text size={13} weight={500} color={colors.ink2}>
              {w.with}
            </Text>
            {options.map((row) => (
              <Recipient
                key={row.person}
                row={row}
                checked={recipients.includes(row.person)}
                disabled={data.pending}
                toggle={() =>
                  setRecipients((ids) =>
                    ids.includes(row.person) ? ids.filter((id) => id !== row.person) : [...ids, row.person],
                  )
                }
              />
            ))}
          </View>
          <View style={{ gap: 9 }}>
            <FormField
              label={w.place}
              error={
                place.trim() && recipients.length && !missing && !invalidMinutes && !valid ? w.invalid : null
              }
              placeholder={w.example}
              value={place}
              onChangeText={setPlace}
              maxLength={80}
              editable={!data.pending}
              autoComplete="off"
              autoCorrect={false}
              spellCheck={false}
              importantForAutofill="no"
            />
            {pin.supported ? (
              <>
                {pin.point ? (
                  <Text size={13.5} color={colors.ink2} accessibilityLiveRegion="polite">
                    {fillWords(w.accuracy, { n: String(Math.ceil(pin.point.accuracyM)) })}
                  </Text>
                ) : null}
                <Button
                  variant="secondary"
                  wrap
                  icon={pin.point ? X : MapPin}
                  label={pin.point ? w.removePin : pin.waiting ? w.locating : w.pin}
                  disabled={data.pending || pin.waiting}
                  onPress={pin.point ? pin.remove : () => void pin.add()}
                />
                <FormMessage text={pin.failed ? w.failedPin : null} />
              </>
            ) : null}
          </View>
          <FormField
            label={w.etaLabel}
            keyboardType="number-pad"
            value={minutes}
            onChangeText={setMinutes}
            editable={!data.pending}
            error={invalidMinutes ? w.invalid : null}
          />
          <View style={{ gap: 7 }}>
            <Text size={13} weight={500} color={colors.ink2}>
              {w.duration}
            </Text>
            <Segmented
              label={w.duration}
              options={[
                { value: '15', label: w.short },
                { value: '60', label: w.long },
              ]}
              value={duration}
              onChange={setDuration}
              disabled={data.pending}
            />
          </View>
          <FormMessage text={attempt === 'send' ? failure : null} />
          <Button
            label={w.send}
            size="lg"
            disabled={!canSend}
            busy={data.pending && attempt === 'send'}
            onPress={() => void send()}
          />
        </>
      )}
    </>
  );
  return frame(
    <>
      <Text size={21} weight={600} tracking={-0.025} accessibilityRole="header">
        {title}
      </Text>
      {data.sharing ? form : consent}
      <Button label={w.cancel} variant="secondary" disabled={data.pending} onPress={close} />
    </>,
  );
}
