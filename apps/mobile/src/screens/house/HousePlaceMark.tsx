/**
 * The two controls that settle a device in House settings on the phone: where it is (a room or Technical) and who may
 * use it (Everyday, Door, Only me). Devices to place or mark use them, and so does a Home Assistant automation that
 * stays only because of how one of its devices is set up.
 */
import type { HouseDeviceClass, HouseSettingsResponse } from '@whombat/core';
import { View } from 'react-native';
import { useMobileT } from '../../i18n';
import { Button } from '../../ui/primitives';

export type HousePlacement = { placement: 'room'; roomId: string } | { placement: 'technical'; roomId: null };

export function HousePlaceButtons({
  rooms,
  roomId,
  technicalNow = false,
  busy,
  technical = true,
  onPlace,
}: {
  rooms: HouseSettingsResponse['rooms'];
  /** The room it is in now, if any. */
  roomId: string | null;
  technicalNow?: boolean;
  busy: boolean;
  /** False where Technical wouldn't help, such as an automation that needs the device in a room. */
  technical?: boolean;
  onPlace: (place: HousePlacement) => void;
}) {
  const { t } = useMobileT();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {rooms.map((r) => (
        <Button
          key={r.id}
          label={r.name}
          variant={roomId === r.id ? 'primary' : 'secondary'}
          disabled={busy}
          onPress={() => onPlace({ placement: 'room', roomId: r.id })}
        />
      ))}
      {technical ? (
        <Button
          label={t('house.settings.technicalPlacement')}
          variant={technicalNow ? 'primary' : 'secondary'}
          disabled={busy}
          onPress={() => onPlace({ placement: 'technical', roomId: null })}
        />
      ) : null}
    </View>
  );
}

export function HouseMarkButtons({
  current,
  busy,
  onMark,
}: {
  /** The class it works as now (everyday until the owner chooses otherwise), or null when unknown. */
  current: HouseDeviceClass | null;
  busy: boolean;
  onMark: (deviceClass: HouseDeviceClass) => void;
}) {
  const { t } = useMobileT();
  const classes: readonly [HouseDeviceClass, string][] = [
    ['everyday', t('house.setup.classEveryday')],
    ['door', t('house.setup.classDoor')],
    ['owner', t('house.setup.classOwner')],
  ];
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {classes.map(([cls, label]) => (
        <Button
          key={cls}
          label={label}
          variant={current === cls ? 'primary' : 'secondary'}
          accessibilityState={{ selected: current === cls }}
          disabled={busy}
          onPress={() => onMark(cls)}
        />
      ))}
    </View>
  );
}
