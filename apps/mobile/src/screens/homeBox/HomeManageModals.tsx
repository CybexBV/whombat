/**
 * Direct home management controls on mobile (Home API 2.6, HOM-146): home place (name, time zone, solar location)
 * card in Settings, empty-home onboarding & floor/room creation on Rooms, and device edit/delete on a Device screen.
 */
import {
  type DeviceKind,
  formatHomeKind,
  homeBoxErrorText,
  type PlainDeviceKind,
} from '@whombat/client/home-box';
import {
  homeDiscoverySpoken,
  homeDiscoveryWords,
  isAccessKind,
  plainDeviceKind,
} from '@whombat/client/home-box-app';
import {
  useHomeDeviceChanges,
  useHomeFloorChanges,
  useHomePlace,
  useHomePlaceSet,
  useHomeRoomChanges,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { showToast } from '../../data/toast';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { Plus, Trash } from '../../ui/icons';
import { Button, SectionLabel } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HomeCard, HomeSmallButton } from './parts';

const EDITABLE_KINDS: readonly PlainDeviceKind[] = [
  'light',
  'power',
  'blind',
  'climate',
  'valve',
  'sensor',
  'contact',
  'button',
  'energy',
  'charger',
  'ventilation',
  'interface',
];

/** Settings card for the home's own name, time zone, and solar coordinates (Home API 2.5). */
export function PlaceSettingsCard({ here }: { here: HomeBoxHere }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const dw = homeDiscoveryWords(rawLocale).place;
  const spoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const place = useHomePlace(here.app, spoken && here.powers.setUp);
  const save = useHomePlaceSet(here.app);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [timeZone, setTimeZone] = useState('Europe/Amsterdam');
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  if (!spoken || !here.powers.setUp) return null;

  const startEdit = () => {
    const p = place.data;
    setName(p?.name ?? '');
    setTimeZone(p?.timeZone ?? 'Europe/Amsterdam');
    setLat(p?.location ? String(p.location.latitude) : '');
    setLon(p?.location ? String(p.location.longitude) : '');
    setFormError(null);
    setOpen(true);
  };

  const onSave = () => {
    setFormError(null);
    const latTrim = lat.trim().replace(',', '.');
    const lonTrim = lon.trim().replace(',', '.');
    let location: { latitude: number; longitude: number } | null = null;
    if (latTrim !== '' || lonTrim !== '') {
      const parsedLat = Number(latTrim);
      const parsedLon = Number(lonTrim);
      if (
        latTrim === '' ||
        lonTrim === '' ||
        !Number.isFinite(parsedLat) ||
        !Number.isFinite(parsedLon) ||
        parsedLat < -90 ||
        parsedLat > 90 ||
        parsedLon < -180 ||
        parsedLon > 180
      ) {
        setFormError(dw.invalidCoordinates);
        return;
      }
      location = { latitude: parsedLat, longitude: parsedLon };
    }
    save.mutate(
      {
        name: name.trim() || undefined,
        timeZone: timeZone.trim() || undefined,
        location,
      },
      {
        onSuccess: () => {
          showToast(dw.saved);
          setOpen(false);
        },
        onError: (err) => {
          setFormError(homeBoxErrorText(err, { locale: rawLocale }));
        },
      },
    );
  };

  const p = place.data;
  const locText = p?.location
    ? `${p.location.latitude.toFixed(2)}, ${p.location.longitude.toFixed(2)}`
    : dw.notSet;

  return (
    <View style={{ gap: 6 }}>
      <SectionLabel>{dw.rowLabel}</SectionLabel>
      <HomeCard>
        <View style={{ padding: 16, gap: 6 }}>
          <View
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
          >
            <View style={{ flex: 1 }}>
              <Text size={15} weight={600}>
                {p ? `${p.name} · ${p.timeZone}` : '…'}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {locText}
              </Text>
            </View>
            <HomeSmallButton label={dw.change} onPress={startEdit} />
          </View>
        </View>
      </HomeCard>
      <Sheet visible={open} onClose={() => setOpen(false)} label={dw.title} title={dw.title}>
        <SheetScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {dw.lead}
          </Text>
          <FormField label={dw.name} value={name} onChangeText={setName} maxLength={80} />
          <FormField
            label={dw.timeZone}
            value={timeZone}
            onChangeText={setTimeZone}
            mono
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text size={12.5} color={theme.colors.mut}>
            {dw.timeZoneHint}
          </Text>
          <FormField label={dw.latitude} value={lat} onChangeText={setLat} placeholder="52.37" mono />
          <FormField label={dw.longitude} value={lon} onChangeText={setLon} placeholder="4.90" mono />
          <Text size={12.5} color={theme.colors.mut}>
            {dw.locationHint}
          </Text>
          {formError ? (
            <Text size={13} color={theme.colors.warnText}>
              {formError}
            </Text>
          ) : null}
          <Button variant="primary" size="lg" label={save.isPending ? dw.saving : dw.save} onPress={onSave} />
        </SheetScrollView>
      </Sheet>
    </View>
  );
}

/** First-run empty-home onboarding card + Add floor / Add room sheet for admins (Home API 2.5). */
export function RoomsManageCard({
  here,
  floors,
  empty,
  onDiscover,
}: {
  here: HomeBoxHere;
  floors: readonly { id: string; name: string }[];
  empty: boolean;
  onDiscover: () => void;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const dw = homeDiscoveryWords(rawLocale);
  const spoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const floorApi = useHomeFloorChanges(here.app);
  const roomApi = useHomeRoomChanges(here.app);
  const [sheet, setSheet] = useState<'floor' | 'room' | null>(null);
  const [name, setName] = useState('');
  const [floorId, setFloorId] = useState(floors[0]?.id ?? '');
  const [outside, setOutside] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  if (!here.powers.setUp || !spoken) return null;

  const submitFloor = () => {
    if (!name.trim()) return;
    setSheetError(null);
    floorApi.create.mutate(
      { name: name.trim() },
      {
        onSuccess: (created) => {
          showToast(dw.manage.saved);
          setFloorId(created.floor);
          setName('');
          setSheet(null);
        },
        onError: (err) => setSheetError(homeBoxErrorText(err, { locale: rawLocale })),
      },
    );
  };

  const submitRoom = () => {
    const targetFloor = floorId || floors[0]?.id;
    if (!name.trim() || !targetFloor) return;
    setSheetError(null);
    roomApi.create.mutate(
      { floor: targetFloor, name: name.trim(), outside },
      {
        onSuccess: () => {
          showToast(dw.manage.saved);
          setName('');
          setOutside(false);
          setSheet(null);
        },
        onError: (err) => setSheetError(homeBoxErrorText(err, { locale: rawLocale })),
      },
    );
  };

  return (
    <>
      {empty ? (
        <HomeCard>
          <View style={{ padding: 18, gap: 10 }}>
            <Text size={17} weight={700}>
              {dw.emptyHome.title}
            </Text>
            <Text size={14} lh={1.45} color={theme.colors.mut}>
              {dw.emptyHome.body}
            </Text>
            <Button variant="primary" size="md" label={dw.emptyHome.scanAction} onPress={onDiscover} />
            <Button
              variant="secondary"
              size="md"
              icon={Plus}
              label={floors.length > 0 ? dw.emptyHome.addRoomAction : dw.manage.addFloor}
              onPress={() => {
                setName('');
                setFloorId(floors[0]?.id ?? '');
                setSheet(floors.length > 0 ? 'room' : 'floor');
              }}
            />
          </View>
        </HomeCard>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <HomeSmallButton label={dw.addDevices} onPress={onDiscover} />
          <HomeSmallButton
            label={dw.manage.addFloor}
            onPress={() => {
              setName('');
              setSheet('floor');
            }}
          />
          {floors.length > 0 ? (
            <HomeSmallButton
              label={dw.manage.addRoom}
              onPress={() => {
                setName('');
                setFloorId(floors[0]?.id ?? '');
                setSheet('room');
              }}
            />
          ) : null}
        </View>
      )}

      <Sheet
        visible={sheet === 'floor'}
        onClose={() => setSheet(null)}
        label={dw.manage.addFloor}
        title={dw.manage.addFloor}
      >
        <SheetScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
          <FormField label={dw.manage.floorName} value={name} onChangeText={setName} maxLength={80} />
          {sheetError ? (
            <Text size={13} color={theme.colors.warnText}>
              {sheetError}
            </Text>
          ) : null}
          <Button
            variant="primary"
            size="lg"
            label={dw.manage.save}
            busy={floorApi.create.isPending}
            onPress={submitFloor}
          />
        </SheetScrollView>
      </Sheet>

      <Sheet
        visible={sheet === 'room'}
        onClose={() => setSheet(null)}
        label={dw.manage.addRoom}
        title={dw.manage.addRoom}
      >
        <SheetScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {floors.map((f) => {
              const picked = (floorId || floors[0]?.id) === f.id;
              return (
                <Touchable
                  key={f.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: picked }}
                  feedback="wash"
                  ringRadius={10}
                  onPress={() => setFloorId(f.id)}
                  style={{
                    minHeight: 44,
                    paddingHorizontal: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: picked ? theme.colors.btn : theme.colors.line2,
                    backgroundColor: picked ? theme.colors.btn : theme.colors.sf,
                    justifyContent: 'center',
                  }}
                >
                  <Text size={13.5} weight={600} color={picked ? theme.colors.btnfg : theme.colors.ink}>
                    {f.name}
                  </Text>
                </Touchable>
              );
            })}
          </View>
          <FormField label={dw.manage.roomName} value={name} onChangeText={setName} maxLength={80} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text size={14}>{dw.manage.roomOutside}</Text>
            <Switch
              value={outside}
              onValueChange={setOutside}
              {...switchColors(theme, outside)}
              style={{ minHeight: 44 }}
            />
          </View>
          {sheetError ? (
            <Text size={13} color={theme.colors.warnText}>
              {sheetError}
            </Text>
          ) : null}
          <Button
            variant="primary"
            size="lg"
            label={dw.manage.save}
            busy={roomApi.create.isPending}
            onPress={submitRoom}
          />
        </SheetScrollView>
      </Sheet>
    </>
  );
}

/** Admin edit/delete card on a Device screen (Home API 2.5). */
export function DeviceManageCard({
  here,
  deviceId,
  initialName,
  initialKind,
  initialRoom,
  rooms,
  onDeleted,
}: {
  here: HomeBoxHere;
  deviceId: string;
  initialName: string;
  initialKind: DeviceKind;
  initialRoom: string | null;
  rooms: readonly { id: string; name: string }[];
  onDeleted: () => void;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const dw = homeDiscoveryWords(rawLocale);
  const spoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const deviceApi = useHomeDeviceChanges(here.app);
  const [syncedKey, setSyncedKey] = useState(
    `${deviceId}:${initialName}:${initialKind}:${initialRoom ?? ''}`,
  );
  const [name, setName] = useState(initialName);
  // A gate, garage door or lock is made and named by its own setup (Settings → Security), never from here.
  const own = isAccessKind(initialKind);
  const plain = plainDeviceKind(initialKind, 'contact');
  const [kind, setKind] = useState<PlainDeviceKind>(plain);
  const [room, setRoom] = useState(initialRoom ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const nextSyncKey = `${deviceId}:${initialName}:${initialKind}:${initialRoom ?? ''}`;
  if (syncedKey !== nextSyncKey) {
    setSyncedKey(nextSyncKey);
    setName(initialName);
    setKind(plain);
    setRoom(initialRoom ?? '');
    setConfirmDelete(false);
    setErrorText(null);
  }

  if (!here.powers.setUp || !spoken || own) return null;

  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 12 }}>
        <Text size={15.5} weight={600}>
          {dw.manage.editDevice}
        </Text>
        <FormField label={dw.manage.deviceName} value={name} onChangeText={setName} maxLength={80} />
        <View style={{ gap: 6 }}>
          <Text size={13} weight={500} color={theme.colors.ink2}>
            {dw.manage.deviceKind}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {EDITABLE_KINDS.map((k) => {
              const picked = kind === k;
              return (
                <Touchable
                  key={k}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: picked }}
                  feedback="wash"
                  ringRadius={10}
                  onPress={() => setKind(k)}
                  style={{
                    minHeight: 44,
                    paddingHorizontal: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: picked ? theme.colors.btn : theme.colors.line2,
                    backgroundColor: picked ? theme.colors.btn : theme.colors.sf,
                    justifyContent: 'center',
                  }}
                >
                  <Text size={12.5} weight={600} color={picked ? theme.colors.btnfg : theme.colors.ink}>
                    {formatHomeKind(k, rawLocale)}
                  </Text>
                </Touchable>
              );
            })}
          </View>
        </View>
        {rooms.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Text size={13} weight={500} color={theme.colors.ink2}>
              {dw.manage.deviceRoom}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {[{ id: '', name: dw.noRoomOption }, ...rooms].map((r) => {
                const picked = room === r.id;
                return (
                  <Touchable
                    key={r.id || '_none'}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: picked }}
                    feedback="wash"
                    ringRadius={10}
                    onPress={() => setRoom(r.id)}
                    style={{
                      minHeight: 44,
                      paddingHorizontal: 10,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: picked ? theme.colors.btn : theme.colors.line2,
                      backgroundColor: picked ? theme.colors.btn : theme.colors.sf,
                      justifyContent: 'center',
                    }}
                  >
                    <Text size={12.5} weight={600} color={picked ? theme.colors.btnfg : theme.colors.ink}>
                      {r.name}
                    </Text>
                  </Touchable>
                );
              })}
            </View>
          </View>
        ) : null}
        {errorText ? (
          <Text size={13} color={theme.colors.warnText}>
            {errorText}
          </Text>
        ) : null}
        {confirmDelete ? (
          <View style={{ gap: 8 }}>
            <Text size={13} color={theme.colors.warnText}>
              {dw.manage.deleteDeviceConfirm.replace('{name}', name)}
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                variant="secondary"
                size="md"
                label={dw.manage.cancel}
                onPress={() => setConfirmDelete(false)}
                style={{ flex: 1 }}
              />
              <Button
                variant="secondary"
                size="md"
                icon={Trash}
                label={dw.manage.confirmRemove}
                busy={deviceApi.remove.isPending}
                onPress={() => {
                  setErrorText(null);
                  deviceApi.remove.mutate(
                    { device: deviceId },
                    {
                      onSuccess: () => {
                        showToast(dw.manage.removed);
                        onDeleted();
                      },
                      onError: (err) => setErrorText(homeBoxErrorText(err, { locale: rawLocale })),
                    },
                  );
                }}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button
              variant="primary"
              size="md"
              label={dw.manage.save}
              busy={deviceApi.update.isPending}
              onPress={() => {
                if (!name.trim()) return;
                setErrorText(null);
                deviceApi.update.mutate(
                  { device: deviceId, name: name.trim(), kind, room: room || null },
                  {
                    onSuccess: () => showToast(dw.manage.saved),
                    onError: (err) => setErrorText(homeBoxErrorText(err, { locale: rawLocale })),
                  },
                );
              }}
              style={{ flex: 1 }}
            />
            <Button
              variant="secondary"
              size="md"
              icon={Trash}
              label={dw.manage.deleteDevice}
              busy={deviceApi.remove.isPending}
              onPress={() => setConfirmDelete(true)}
            />
          </View>
        )}
      </View>
    </HomeCard>
  );
}
