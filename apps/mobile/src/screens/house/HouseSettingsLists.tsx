/**
 * House settings' Doors and gates and Technical on the phone: which devices show in those parts of the House page,
 * changed one device at a time with `house.devices.set`. Doors and gates lists what shows there with a switch each (a
 * lock or the alarm always shows), then the switches, buttons and covers the owner may mark as a door. Technical lists
 * its devices in the page's order, each to take out (it then waits to be placed), then the devices that may go in.
 */
import { formatHouseName, houseMoveInList } from '@whombat/client/house';
import { useHouseDevicesPages, type useHouseDevicesSet } from '@whombat/client/house/react';
import { houseTechnicalGroupName } from '@whombat/core';
import type {
  HouseDevicesFilter,
  HouseSettingsDeviceItem,
  HouseSettingsResponse,
} from '@whombat/core/contracts';
import { type ReactNode, useState } from 'react';
import { Switch, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronDown, ChevronUp } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HouseSectionLabel } from './HouseIcons';

type DeviceUpdate = Parameters<ReturnType<typeof useHouseDevicesSet>['mutateAsync']>[0];

/** Where a row sits in its list: its place, the rows loaded, and whether that is the whole list. */
interface RowPlace {
  index: number;
  devices: readonly HouseSettingsDeviceItem[];
  complete: boolean;
}

/** The Technical part's name: the house's own for it, else “Technical”. */
export function useTechnicalName(groups: HouseSettingsResponse['groups'] | undefined): string {
  const { t } = useMobileT();
  return houseTechnicalGroupName(groups ?? []) ?? t('house.technical');
}

/** “3 devices”, “1 device”, “None yet”: how many show in one part of the page. */
export function useShownCount(): (n: number) => string {
  const { t } = useMobileT();
  return (n) =>
    n === 0
      ? t('house.settings.shownNone')
      : n === 1
        ? t('house.settings.shownOne')
        : t('house.settings.shownCount', { count: n });
}

/** Where a device is: its room, Technical, or not in a room yet. */
function useWhereOf(settings: HouseSettingsResponse): (dev: HouseSettingsDeviceItem) => string {
  const { t } = useMobileT();
  const technical = useTechnicalName(settings.groups);
  return (dev) =>
    dev.placement === 'technical'
      ? technical
      : ((dev.roomId ? settings.rooms.find((r) => r.id === dev.roomId)?.name : null) ??
        t('house.settings.notInRoom'));
}

function Hint({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} color={theme.colors.mut}>
      {children}
    </Text>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const { t } = useMobileT();
  const theme = useTheme();
  return (
    <TextInput
      style={{
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        color: theme.colors.ink,
        fontSize: 15,
      }}
      value={value}
      onChangeText={onChange}
      placeholder={t('house.settings.findDevice')}
      placeholderTextColor={theme.colors.mut}
      accessibilityLabel={t('house.settings.findDevice')}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="search"
    />
  );
}

/** One paged list of devices in a card, a line when it is empty, and Show more. */
function DeviceList({
  burrow,
  filter,
  q,
  empty,
  row,
}: {
  burrow: string;
  filter: HouseDevicesFilter;
  q?: string;
  empty: string;
  row: (dev: HouseSettingsDeviceItem, name: string, at: RowPlace) => ReactNode;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const theme = useTheme();
  const pages = useHouseDevicesPages(burrow, filter, q);
  if (pages.isLoading) return <Hint>{t('house.loading')}</Hint>;
  if (pages.devices.length === 0) return <Hint>{empty}</Hint>;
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
        {pages.devices.map((dev, index) =>
          row(dev, formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, rawLocale ?? 'en'), {
            index,
            devices: pages.devices,
            complete: !pages.hasMore,
          }),
        )}
      </View>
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

function DeviceRow({
  name,
  line,
  first,
  end,
}: {
  name: string;
  line: string;
  first: boolean;
  end?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 60,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600}>
          {name}
        </Text>
        <Text size={12.5} color={theme.colors.mut}>
          {line}
        </Text>
      </View>
      {end}
    </View>
  );
}

/** Doors and gates: what shows there, and what else the owner may mark as a door. */
export function MobileDoorsEditor({
  burrow,
  settings,
  busy,
  onUpdate,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  busy: boolean;
  /** Saves one change; false when it was refused (the sheet says why). */
  onUpdate: (input: DeviceUpdate) => Promise<boolean>;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const whereOf = useWhereOf(settings);
  const [q, setQ] = useState('');
  // Marked everyday it leaves Doors and gates; marked a door it joins them. “Only you” would keep a door a door.
  const doorSwitch = (dev: HouseSettingsDeviceItem, name: string, on: boolean) => (
    <Switch
      style={{ minHeight: 44 }}
      value={on}
      disabled={busy}
      accessibilityLabel={t('house.settings.doorSwitch', { name })}
      onValueChange={() => void onUpdate({ deviceId: dev.id, deviceClass: on ? 'everyday' : 'door' })}
      {...switchColors(theme, on)}
    />
  );
  return (
    <View style={{ gap: 12 }}>
      <Hint>{t('house.settings.doorsHint')}</Hint>
      <DeviceList
        burrow={burrow}
        filter="doors"
        empty={t('house.settings.shownNone')}
        row={(dev, name, at) => (
          <DeviceRow
            key={dev.id}
            name={name}
            first={at.index === 0}
            line={dev.doorChoice ? whereOf(dev) : `${whereOf(dev)} · ${t('house.settings.doorAlways')}`}
            end={dev.doorChoice ? doorSwitch(dev, name, true) : null}
          />
        )}
      />
      <View style={{ gap: 6, marginTop: 6 }}>
        <HouseSectionLabel>{t('house.settings.addDoor')}</HouseSectionLabel>
        <SearchField value={q} onChange={setQ} />
      </View>
      <DeviceList
        burrow={burrow}
        filter="door_choices"
        q={q}
        empty={t('house.settings.nothingToAdd')}
        row={(dev, name, at) => (
          <DeviceRow
            key={dev.id}
            name={name}
            first={at.index === 0}
            line={whereOf(dev)}
            end={doorSwitch(dev, name, false)}
          />
        )}
      />
    </View>
  );
}

/** Technical: its devices in the page's order, and the devices the owner may put there. */
export function MobileTechnicalEditor({
  burrow,
  settings,
  busy,
  onUpdate,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  busy: boolean;
  /** Saves one change; false when it was refused (the sheet says why). */
  onUpdate: (input: DeviceUpdate) => Promise<boolean>;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const whereOf = useWhereOf(settings);
  const [q, setQ] = useState('');
  const sourceOf = (dev: HouseSettingsDeviceItem) =>
    settings.sources.find((s) => s.id === dev.sourceId)?.name ?? whereOf(dev);
  // A move saves the new place of every device it shifts, one after another, as House orders Technical by them.
  const move = async (devices: readonly HouseSettingsDeviceItem[], id: string, step: -1 | 1) => {
    for (const change of houseMoveInList(devices, id, step)) if (!(await onUpdate(change))) return;
  };
  const moveButton = (dev: HouseSettingsDeviceItem, name: string, at: RowPlace, step: -1 | 1) => {
    const disabled = busy || (step < 0 ? at.index === 0 : at.index === at.devices.length - 1);
    const Icon = step < 0 ? ChevronUp : ChevronDown;
    return (
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={t(step < 0 ? 'house.settings.moveUp' : 'house.settings.moveDown', { name })}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void move(at.devices, dev.id, step)}
        feedback="wash"
        ringRadius={22}
        style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon size={20} color={disabled ? theme.colors.line2 : theme.colors.ink2} />
      </Touchable>
    );
  };
  return (
    <View style={{ gap: 12 }}>
      <Hint>{t('house.settings.technicalHint')}</Hint>
      <DeviceList
        burrow={burrow}
        filter="technical"
        empty={t('house.settings.shownNone')}
        row={(dev, name, at) => (
          <DeviceRow
            key={dev.id}
            name={name}
            first={at.index === 0}
            line={sourceOf(dev)}
            end={
              <>
                {/* Moving needs the whole list: a device on a later page would keep a place among these. */}
                {at.complete && at.devices.length > 1 ? (
                  <View style={{ flexDirection: 'row' }}>
                    {moveButton(dev, name, at, -1)}
                    {moveButton(dev, name, at, 1)}
                  </View>
                ) : null}
                {/* Taken out, it waits under devices to place, where the owner picks its room. */}
                <Button
                  label={t('house.settings.takeOut')}
                  accessibilityLabel={`${t('house.settings.takeOut')}: ${name}`}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => void onUpdate({ deviceId: dev.id, placement: 'unplaced', roomId: null })}
                />
              </>
            }
          />
        )}
      />
      <Hint>{t('house.settings.takeOutHint')}</Hint>
      <View style={{ gap: 6, marginTop: 6 }}>
        <HouseSectionLabel>{t('house.settings.addTechnical')}</HouseSectionLabel>
        <SearchField value={q} onChange={setQ} />
      </View>
      <DeviceList
        burrow={burrow}
        filter="technical_choices"
        q={q}
        empty={t('house.settings.nothingToAdd')}
        row={(dev, name, at) => (
          <DeviceRow
            key={dev.id}
            name={name}
            first={at.index === 0}
            line={whereOf(dev)}
            end={
              <Button
                label={t('house.settings.add')}
                accessibilityLabel={`${t('house.settings.add')}: ${name}`}
                variant="secondary"
                disabled={busy}
                onPress={() => void onUpdate({ deviceId: dev.id, placement: 'technical', roomId: null })}
              />
            }
          />
        )}
      />
    </View>
  );
}
