/**
 * House settings' own pages for the house itself (phone): rooms and groups, devices to place, mark or remove, the
 * inside temperature, temperature limits and Home Assistant's people. The sheet picks which one shows.
 */
import { formatHouseName } from '@whombat/client/house';
import {
  useHouseDevicesPages,
  type useHouseDevicesSet,
  type useHouseRoomsSet,
} from '@whombat/client/house/react';
import type { HouseTempUnit } from '@whombat/core';
import type { HouseDevicesFilter, HouseSettingsResponse } from '@whombat/core/contracts';
import { formatLocaleNumber, parseLocaleNumber } from '@whombat/core/i18n';
import { useState } from 'react';
import { Platform, Switch, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { HouseMarkButtons, HousePlaceButtons } from './HousePlaceMark';
import { sameDraft, useHeaderSave, useUnsavedChanges } from './settingsGuard';

export function MobileRoomsEditor({
  settings,
  saving,
  inputStyle,
  onSave,
}: {
  settings: HouseSettingsResponse;
  saving: boolean;
  inputStyle: object;
  onSave: (body: Parameters<ReturnType<typeof useHouseRoomsSet>['mutateAsync']>[0]) => Promise<void>;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const [name, setName] = useState(settings.name);
  const [groups, setGroups] = useState(() =>
    settings.groups
      .filter((g) => g.kind === 'rooms')
      .map((g) => ({ id: g.id as string | undefined, name: g.name, externalFloorId: g.externalFloorId })),
  );
  const [rooms, setRooms] = useState(() =>
    settings.rooms.map((r) => ({
      id: r.id as string | undefined,
      groupId: r.groupId as string | undefined,
      groupIndex: undefined as number | undefined,
      name: r.name,
      icon: r.icon,
      externalAreaId: r.externalAreaId,
    })),
  );
  const [newGroup, setNewGroup] = useState('');
  const [newRoom, setNewRoom] = useState('');
  const [opened] = useState(() => ({ name, groups, rooms }));
  useUnsavedChanges(
    !sameDraft({ name, groups, rooms }, opened) || Boolean(newGroup.trim() || newRoom.trim()),
  );
  const save = () =>
    void onSave({
      revision: settings.revision,
      name: name.trim() || settings.name,
      groups: groups.map((g, i) => ({
        ...(g.id ? { id: g.id } : {}),
        name: g.name.trim() || 'Rooms',
        position: i,
        externalFloorId: g.externalFloorId,
      })),
      rooms: rooms.map((r, i) => ({
        ...(r.id ? { id: r.id } : {}),
        ...(r.groupId ? { groupId: r.groupId } : { groupIndex: r.groupIndex ?? 0 }),
        name: r.name.trim() || 'Room',
        icon: r.icon,
        position: i,
        externalAreaId: r.externalAreaId,
      })),
    });
  // A long page: Save sits in the header, in reach wherever the person is on it.
  useHeaderSave({
    label: saving ? t('house.settings.saving') : t('house.settings.save'),
    busy: saving,
    disabled: saving,
    onPress: save,
  });

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 6 }}>
        <Text size={13} weight={600} color={theme.colors.mut}>
          {t('house.settings.houseName')}
        </Text>
        <TextInput style={inputStyle} value={name} onChangeText={setName} />
      </View>

      <View style={{ gap: 8 }}>
        <HouseSectionLabel>{t('house.settings.groupLabel')}</HouseSectionLabel>
        {groups.map((g, idx) => (
          <View key={g.id ?? `g-${idx}`} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <TextInput
              style={[inputStyle, { flex: 1 }]}
              value={g.name}
              onChangeText={(val) =>
                setGroups((prev) => prev.map((x, i) => (i === idx ? { ...x, name: val } : x)))
              }
            />
            {groups.length > 1 ? (
              <Button
                label={t('house.settings.remove')}
                variant="secondary"
                onPress={() => setGroups((prev) => prev.filter((_, i) => i !== idx))}
              />
            ) : null}
          </View>
        ))}
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <TextInput
            style={[inputStyle, { flex: 1 }]}
            value={newGroup}
            onChangeText={setNewGroup}
            placeholder={t('house.settings.newGroupPlaceholder')}
            placeholderTextColor={theme.colors.mut}
          />
          <Button
            label={t('house.settings.addGroup')}
            variant="secondary"
            onPress={() => {
              if (!newGroup.trim()) return;
              setGroups((prev) => [...prev, { id: undefined, name: newGroup.trim(), externalFloorId: null }]);
              setNewGroup('');
            }}
          />
        </View>
      </View>

      <View style={{ gap: 8 }}>
        <HouseSectionLabel>{t('house.settings.roomLabel')}</HouseSectionLabel>
        {rooms.map((r, idx) => (
          <View key={r.id ?? `r-${idx}`} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <TextInput
              style={[inputStyle, { flex: 1 }]}
              value={r.name}
              onChangeText={(val) =>
                setRooms((prev) => prev.map((x, i) => (i === idx ? { ...x, name: val } : x)))
              }
            />
            <Button
              label={t('house.settings.remove')}
              variant="secondary"
              onPress={() => setRooms((prev) => prev.filter((_, i) => i !== idx))}
            />
          </View>
        ))}
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <TextInput
            style={[inputStyle, { flex: 1 }]}
            value={newRoom}
            onChangeText={setNewRoom}
            placeholder={t('house.settings.newRoomPlaceholder')}
            placeholderTextColor={theme.colors.mut}
          />
          <Button
            label={t('house.settings.addRoom')}
            variant="secondary"
            onPress={() => {
              const first = groups[0];
              if (!newRoom.trim() || !first) return;
              setRooms((prev) => [
                ...prev,
                {
                  id: undefined,
                  groupId: first.id,
                  groupIndex: first.id ? undefined : 0,
                  name: newRoom.trim(),
                  icon: 'home',
                  externalAreaId: null,
                },
              ]);
              setNewRoom('');
            }}
          />
        </View>
      </View>
    </View>
  );
}

export function MobileDeviceDrawer({
  burrow,
  filter,
  rooms,
  busy,
  onUpdate,
}: {
  burrow: string;
  filter: HouseDevicesFilter;
  rooms: HouseSettingsResponse['rooms'];
  busy: boolean;
  onUpdate: (body: Parameters<ReturnType<typeof useHouseDevicesSet>['mutateAsync']>[0]) => Promise<void>;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const pages = useHouseDevicesPages(burrow, filter);

  return (
    <View style={{ gap: 12 }}>
      {pages.isLoading ? (
        <Text size={14} color={theme.colors.mut}>
          {t('house.loading')}
        </Text>
      ) : pages.devices.length === 0 ? (
        <Text size={14} color={theme.colors.mut}>
          {filter === 'to_place'
            ? t('house.settings.toPlaceNone')
            : filter === 'to_mark'
              ? t('house.settings.toMarkNone')
              : t('house.settings.goneNone')}
        </Text>
      ) : (
        <View
          style={{
            backgroundColor: theme.colors.sf,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.colors.line,
            overflow: 'hidden',
          }}
        >
          {pages.devices.map((dev, idx) => {
            const displayName = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
            return (
              <View
                key={dev.id}
                style={{
                  gap: 8,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View>
                  <Text size={15} weight={600}>
                    {displayName}
                  </Text>
                  <Text size={12.5} color={theme.colors.mut}>
                    {dev.primaryKinds.join(' · ')}
                  </Text>
                </View>

                {filter === 'to_place' ? (
                  <HousePlaceButtons
                    rooms={rooms}
                    roomId={dev.roomId}
                    technicalNow={dev.placement === 'technical'}
                    busy={busy}
                    onPlace={(place) => void onUpdate({ deviceId: dev.id, ...place })}
                  />
                ) : filter === 'to_mark' ? (
                  <HouseMarkButtons
                    current={dev.ownerSetClass ? dev.deviceClass : null}
                    busy={busy}
                    onMark={(cls) => void onUpdate({ deviceId: dev.id, deviceClass: cls })}
                  />
                ) : (
                  <Button
                    label={t('house.settings.remove')}
                    variant="secondary"
                    disabled={busy}
                    onPress={() => void onUpdate({ deviceId: dev.id, remove: true })}
                  />
                )}
              </View>
            );
          })}
        </View>
      )}

      {pages.hasMore ? (
        <Button
          label={t('house.settings.loadMore')}
          variant="secondary"
          busy={pages.isFetching}
          onPress={pages.more}
        />
      ) : null}
    </View>
  );
}

export function MobileInsideTempEditor({
  settings,
  saving,
  onSave,
}: {
  settings: HouseSettingsResponse;
  saving: boolean;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const [selected, setSelected] = useState<string[]>(settings.insideSensorIds);
  useUnsavedChanges(!sameDraft([...selected].sort(), [...settings.insideSensorIds].sort()));
  // A list as long as the house's sensors: Save sits in the header, in reach wherever the person is on it.
  useHeaderSave({
    label: saving ? t('house.settings.saving') : t('house.settings.save'),
    busy: saving,
    disabled: saving,
    onPress: () => void onSave(selected),
  });

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          backgroundColor: theme.colors.sf,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line,
          overflow: 'hidden',
        }}
      >
        {settings.insideSensorOptions.map((opt, idx) => {
          const checked = selected.includes(opt.capabilityId);
          return (
            <View
              key={opt.capabilityId}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingHorizontal: 14,
                paddingVertical: 12,
                borderTopWidth: idx === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600}>
                  {opt.roomName ?? opt.name}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {opt.name}
                </Text>
              </View>
              <View style={{ minHeight: 44, justifyContent: 'center' }}>
                <Switch
                  value={checked}
                  accessibilityLabel={opt.roomName ?? opt.name}
                  onValueChange={() => toggle(opt.capabilityId)}
                  accessibilityRole="switch"
                  {...switchColors(theme, checked)}
                  // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                  style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                />
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function MobileTempLimitsEditor({
  settings,
  saving,
  inputStyle,
  onSave,
}: {
  settings: HouseSettingsResponse;
  saving: boolean;
  inputStyle: object;
  onSave: (unit: HouseTempUnit, minTemp: number | null, maxTemp: number | null) => Promise<void>;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
  const [unit, setUnit] = useState<HouseTempUnit>(settings.temperatureUnit ?? 'C');
  // As the person's language writes a number (“18,5” in Dutch); either mark reads back.
  const shown = (n: number | null | undefined) =>
    n != null ? formatLocaleNumber(n, locale, { maximumFractionDigits: 2, useGrouping: false }) : '';
  const [minText, setMinText] = useState(shown(settings.climateLimits?.minTemp));
  const [maxText, setMaxText] = useState(shown(settings.climateLimits?.maxTemp));
  useUnsavedChanges(
    !sameDraft(
      { unit, minText, maxText },
      {
        unit: settings.temperatureUnit ?? 'C',
        minText: shown(settings.climateLimits?.minTemp),
        maxText: shown(settings.climateLimits?.maxTemp),
      },
    ),
  );

  const parseNum = (s: string): number | null => parseLocaleNumber(s, locale);

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 8 }}>
        <HouseSectionLabel>{t('house.settings.tempUnit')}</HouseSectionLabel>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(['C', 'F'] as const).map((u) => (
            <Button
              key={u}
              label={`°${u}`}
              variant={unit === u ? 'primary' : 'secondary'}
              onPress={() => setUnit(u)}
            />
          ))}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <Text size={13} weight={600} color={theme.colors.mut}>
          {`${t('house.settings.minTemp')} (°${unit})`}
        </Text>
        <TextInput style={inputStyle} keyboardType="decimal-pad" value={minText} onChangeText={setMinText} />
      </View>

      <View style={{ gap: 6 }}>
        <Text size={13} weight={600} color={theme.colors.mut}>
          {`${t('house.settings.maxTemp')} (°${unit})`}
        </Text>
        <TextInput style={inputStyle} keyboardType="decimal-pad" value={maxText} onChangeText={setMaxText} />
      </View>

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button
          label={t('house.settings.clearLimits')}
          variant="secondary"
          disabled={saving}
          onPress={() => {
            setMinText('');
            setMaxText('');
          }}
        />
        <Button
          label={saving ? t('house.settings.saving') : t('house.settings.save')}
          variant="primary"
          busy={saving}
          style={{ flex: 1 }}
          onPress={() => void onSave(unit, parseNum(minText), parseNum(maxText))}
        />
      </View>
    </View>
  );
}

export function MobilePeopleMappingEditor({
  settings,
  principals,
  saving,
  onSave,
}: {
  settings: HouseSettingsResponse;
  principals: readonly { id: string; name: string }[];
  saving: boolean;
  onSave: (mappings: { id: string; principalId: string | null; confirmed: boolean }[]) => Promise<void>;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const [rows, setRows] = useState(() =>
    settings.peopleMapping.map((m) => ({
      id: m.id,
      externalName: m.haName,
      principalId: m.principalId,
      confirmed: m.confirmed,
    })),
  );
  const [opened] = useState(rows);
  useUnsavedChanges(!sameDraft(rows, opened));
  // A list as long as Home Assistant's people: Save sits in the header, in reach wherever the person is on it.
  useHeaderSave({
    label: saving ? t('house.settings.saving') : t('house.settings.save'),
    busy: saving,
    disabled: saving,
    onPress: () =>
      void onSave(rows.map((r) => ({ id: r.id, principalId: r.principalId, confirmed: r.confirmed }))),
  });

  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          backgroundColor: theme.colors.sf,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line,
          overflow: 'hidden',
        }}
      >
        {rows.map((row, idx) => (
          <View
            key={row.id}
            style={{
              gap: 8,
              paddingHorizontal: 14,
              paddingVertical: 12,
              borderTopWidth: idx === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={15} weight={600}>
              {row.externalName}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Button
                label={t('house.settings.unmatched')}
                variant={!row.principalId ? 'primary' : 'secondary'}
                onPress={() =>
                  setRows((prev) =>
                    prev.map((x) => (x.id === row.id ? { ...x, principalId: null, confirmed: false } : x)),
                  )
                }
              />
              {principals.map((p) => (
                <Button
                  key={p.id}
                  label={p.name}
                  variant={row.principalId === p.id ? 'primary' : 'secondary'}
                  onPress={() =>
                    setRows((prev) =>
                      prev.map((x) => (x.id === row.id ? { ...x, principalId: p.id, confirmed: true } : x)),
                    )
                  }
                />
              ))}
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}
