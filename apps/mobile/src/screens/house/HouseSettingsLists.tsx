/**
 * House settings' Doors and gates and Technical on the phone: which devices show in those parts of the House page,
 * changed one device at a time with `house.devices.set`. Doors and gates lists what shows there: a door found by its
 * name, or one the owner marked, has a switch, and switching it off asks first; a door known by what it is always
 * shows, and one the owner keeps to themselves stays theirs. Then the switches, buttons and covers the owner may mark
 * as a door. Technical lists its devices in the page's order, each to move or take out (it then waits to be placed),
 * then the devices that may go in. What each row says is in `settingsListRows.ts`.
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
import { Platform, Switch, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronDown, ChevronUp } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HouseSectionLabel } from './HouseIcons';
import {
  doorChoiceRow,
  doorShownRow,
  type TechnicalRow,
  takeOutDoorQuestion,
  technicalRow,
} from './settingsListRows';

type DeviceUpdate = Parameters<ReturnType<typeof useHouseDevicesSet>['mutateAsync']>[0];

/** What both editors get from the sheet. */
interface EditorProps {
  burrow: string;
  settings: HouseSettingsResponse;
  busy: boolean;
  /** Saves one change; false when it was refused (the sheet says why). `quiet` leaves the “Saved” toast out. */
  onUpdate: (input: DeviceUpdate, options?: { quiet?: boolean }) => Promise<boolean>;
  onToast: (text: string) => void;
}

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

/** A device's row: its name and line, a control at the end, or a row of controls under them (`below`). */
function DeviceRow({
  name,
  line,
  first,
  end,
  below,
}: {
  name: string;
  line: string;
  first: boolean;
  end?: ReactNode;
  below?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        gap: 8,
        minHeight: 60,
        paddingHorizontal: 14,
        paddingVertical: 8,
        justifyContent: 'center',
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600}>
            {name}
          </Text>
          {line ? (
            <Text size={12.5} color={theme.colors.mut}>
              {line}
            </Text>
          ) : null}
        </View>
        {end}
      </View>
      {below ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>{below}</View> : null}
    </View>
  );
}

/** Doors and gates: what shows there, and what else the owner may mark as a door. */
export function MobileDoorsEditor({ burrow, settings, busy, onUpdate }: EditorProps) {
  const { t } = useMobileT();
  const theme = useTheme();
  const technical = useTechnicalName(settings.groups);
  const ctx = { t, rooms: settings.rooms, technical };
  const [q, setQ] = useState('');
  // Taking a door out lets everyone who uses lights open it without a question, so the owner says yes to that first.
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null);
  // Marked everyday it leaves Doors and gates; marked a door it joins them. “Only you” would keep a door a door.
  const doorSwitch = (dev: HouseSettingsDeviceItem, name: string, on: boolean) => (
    <View style={{ minHeight: 44, justifyContent: 'center' }}>
      <Switch
        // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
        style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
        value={on}
        disabled={busy}
        accessibilityLabel={t('house.settings.doorSwitch', { name })}
        onValueChange={() =>
          on ? setAsking({ id: dev.id, name }) : void onUpdate({ deviceId: dev.id, deviceClass: 'door' })
        }
        {...switchColors(theme, on)}
      />
    </View>
  );
  if (asking) {
    const question = takeOutDoorQuestion(asking.name, t);
    return (
      <View style={{ gap: 12 }} accessibilityRole="alert">
        <Text size={16} weight={700}>
          {question.title}
        </Text>
        <Text size={14} color={theme.colors.mut}>
          {question.body}
        </Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            label={question.cancel}
            variant="secondary"
            style={{ flex: 1 }}
            onPress={() => setAsking(null)}
          />
          <Button
            label={question.confirm}
            variant="danger"
            style={{ flex: 1 }}
            disabled={busy}
            onPress={() => {
              const { id } = asking;
              setAsking(null);
              void onUpdate({ deviceId: id, deviceClass: 'everyday' });
            }}
          />
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <Hint>{t('house.settings.doorsHint')}</Hint>
      <DeviceList
        burrow={burrow}
        filter="doors"
        empty={t('house.settings.shownNone')}
        row={(dev, name, at) => {
          const row = doorShownRow(dev, ctx);
          return (
            <DeviceRow
              key={dev.id}
              name={name}
              first={at.index === 0}
              line={row.line}
              end={row.door === null ? null : doorSwitch(dev, name, row.door)}
            />
          );
        }}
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
            line={doorChoiceRow(dev, ctx).line}
            end={doorSwitch(dev, name, false)}
          />
        )}
      />
    </View>
  );
}

/** Technical: its devices in the page's order, and the devices the owner may put there. */
export function MobileTechnicalEditor({ burrow, settings, busy, onUpdate, onToast }: EditorProps) {
  const { t } = useMobileT();
  const theme = useTheme();
  const technical = useTechnicalName(settings.groups);
  const ctx = { t, rooms: settings.rooms, technical };
  const [q, setQ] = useState('');
  // One move can take several saves; nothing else may start until they are all done.
  const [moving, setMoving] = useState(false);
  const locked = busy || moving;
  const sourceOf = (dev: HouseSettingsDeviceItem) =>
    settings.sources.find((s) => s.id === dev.sourceId)?.name ?? doorChoiceRow(dev, ctx).line;
  // A move saves the new place of every device it shifts, one after another, as House orders Technical by them.
  const move = async (
    devices: readonly HouseSettingsDeviceItem[],
    id: string,
    name: string,
    step: -1 | 1,
  ) => {
    setMoving(true);
    try {
      for (const change of houseMoveInList(devices, id, step)) {
        if (!(await onUpdate(change, { quiet: true }))) return;
      }
      onToast(t(step < 0 ? 'house.settings.movedUp' : 'house.settings.movedDown', { name }));
    } finally {
      setMoving(false);
    }
  };
  const moveButton = (
    dev: HouseSettingsDeviceItem,
    name: string,
    at: RowPlace,
    row: TechnicalRow,
    step: -1 | 1,
  ) => {
    const disabled = locked || !(step < 0 ? row.move?.up : row.move?.down);
    const Icon = step < 0 ? ChevronUp : ChevronDown;
    return (
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={t(step < 0 ? 'house.settings.moveUp' : 'house.settings.moveDown', { name })}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void move(at.devices, dev.id, name, step)}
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
        row={(dev, name, at) => {
          const row = technicalRow(at.index, at.devices.length, at.complete, dev.id);
          return (
            <DeviceRow
              key={dev.id}
              name={name}
              first={at.index === 0}
              line={sourceOf(dev)}
              // Under the name, so the name keeps the row's width on a phone.
              below={
                <>
                  {row.move ? (
                    <>
                      {moveButton(dev, name, at, row, -1)}
                      {moveButton(dev, name, at, row, 1)}
                    </>
                  ) : null}
                  <View style={{ flex: 1 }} />
                  {/* Taken out, it waits under devices to place, where the owner picks its room. */}
                  <Button
                    label={t('house.settings.takeOut')}
                    accessibilityLabel={`${t('house.settings.takeOut')}: ${name}`}
                    variant="secondary"
                    disabled={locked}
                    onPress={() => void onUpdate({ deviceId: dev.id, placement: 'unplaced', roomId: null })}
                  />
                </>
              }
            />
          );
        }}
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
            line={doorChoiceRow(dev, ctx).line}
            end={
              // The server puts it last in Technical.
              <Button
                label={t('house.settings.add')}
                accessibilityLabel={`${t('house.settings.add')}: ${name}`}
                variant="secondary"
                disabled={locked}
                onPress={() => void onUpdate({ deviceId: dev.id, placement: 'technical', roomId: null })}
              />
            }
          />
        )}
      />
    </View>
  );
}
