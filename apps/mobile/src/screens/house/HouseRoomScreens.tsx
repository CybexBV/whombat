/**
 * Room screens in House settings on the phone: the rows (each screen, what it shows, Change; Add a room screen while
 * another fits) and the page that adds one with the six letters the tablet shows, or changes its name, room, camera
 * still, the doors and whole-house scenes it shows and its calendar, and removes it. Owner only, as all of House
 * settings; hidden when the box has no room screens.
 */
import {
  formatRoomScreenLine,
  HOUSE_ROOM_SCREENS_MAX,
  houseRoomScreenPicksAvailable,
  houseRoomScreensWords,
  roomScreenErrorText,
  roomScreenLettersComplete,
  roomScreenLettersInput,
  roomScreenLettersProblem,
  roomScreenName,
  roomScreenRemoveBody,
} from '@whombat/client/house-room-screens';
import {
  useHouseRoomScreenActions,
  useHouseRoomScreenCalendars,
  useHouseRoomScreens,
} from '@whombat/client/house-room-screens/react';
import { useSessionProtocol } from '@whombat/client/react';
import {
  HOUSE_ROOM_SCREEN_DOORS_MAX,
  HOUSE_ROOM_SCREEN_SCENES_MAX,
  type HouseRoomScreen,
  type HouseRoomScreenCalendarAccount,
  type HouseRoomScreenDoorOption,
  type HouseRoomScreenSceneOption,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { HouseSectionLabel } from './HouseIcons';
import { sameDraft, useUnsavedChanges } from './settingsGuard';

/** Which room screen page is open: a new one, or the screen with this id. */
export type RoomScreenPage = { kind: 'add' } | { kind: 'change'; screenId: string };

function Row({
  title,
  sub,
  action,
  actionLabel,
  first = false,
  onPress,
}: {
  title: string;
  sub: string;
  action: string;
  actionLabel?: string;
  first?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        <Text size={12.5} color={theme.colors.mut}>
          {sub}
        </Text>
      </View>
      <Button
        label={action}
        variant="secondary"
        accessibilityLabel={actionLabel ?? action}
        onPress={onPress}
      />
    </View>
  );
}

export function HouseRoomScreensSection({
  burrow,
  locale,
  onOpen,
}: {
  burrow: string;
  locale: string;
  onOpen: (page: RoomScreenPage) => void;
}) {
  const theme = useTheme();
  const w = houseRoomScreensWords(locale);
  const list = useHouseRoomScreens(burrow);
  if (!list.supported) return null;
  if (list.isError) {
    return (
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.title}</HouseSectionLabel>
        <Text size={13} color={theme.colors.mut}>
          {w.loadFailed}
        </Text>
      </View>
    );
  }
  if (!list.data) return null;
  const { screens, canAdd } = list.data;
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{w.title}</HouseSectionLabel>
      <View>
        {screens.map((screen, idx) => (
          <Row
            key={screen.id}
            title={screen.name}
            sub={formatRoomScreenLine(screen, locale)}
            action={w.change}
            actionLabel={`${w.change}: ${screen.name}`}
            first={idx === 0}
            onPress={() => onOpen({ kind: 'change', screenId: screen.id })}
          />
        ))}
        {canAdd ? (
          <Row
            title={w.addRow}
            sub={w.addRowLine}
            action={w.add}
            actionLabel={w.addRow}
            first={screens.length === 0}
            onPress={() => onOpen({ kind: 'add' })}
          />
        ) : (
          <Text size={13} color={theme.colors.mut}>
            {w.full(HOUSE_ROOM_SCREENS_MAX, { count: HOUSE_ROOM_SCREENS_MAX })}
          </Text>
        )}
      </View>
    </View>
  );
}

export function HouseRoomScreenPage({
  burrow,
  locale,
  page,
  rooms,
  onDone,
  onToast,
}: {
  burrow: string;
  locale: string;
  page: RoomScreenPage;
  rooms: readonly { id: string; name: string }[];
  onDone: () => void;
  onToast: (message: string) => void;
}) {
  const theme = useTheme();
  const words = houseRoomScreensWords(locale);
  const list = useHouseRoomScreens(burrow);
  const actions = useHouseRoomScreenActions(burrow);
  const screen = page.kind === 'change' ? list.data?.screens.find((s) => s.id === page.screenId) : undefined;
  // Doors, whole-house scenes and a calendar go on a screen once it is added, on a box that has them.
  const picks = houseRoomScreenPicksAvailable(useSessionProtocol()) && page.kind === 'change';
  const calendars = useHouseRoomScreenCalendars(burrow, { enabled: picks });
  // A screen removed elsewhere meanwhile: back to the list, which no longer has it.
  const gone = page.kind === 'change' && Boolean(list.data) && !screen;
  useEffect(() => {
    if (gone) onDone();
  }, [gone, onDone]);
  if (page.kind === 'change' && !screen) {
    if (list.isError) {
      return (
        <View style={{ gap: 10, alignItems: 'flex-start' }}>
          <Text size={14} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {words.loadFailed}
          </Text>
          <Button label={words.tryAgain} variant="secondary" onPress={() => void list.refetch()} />
        </View>
      );
    }
    return (
      <Text size={14} color={theme.colors.mut}>
        {words.screen.loading}
      </Text>
    );
  }
  return (
    <RoomScreenForm
      key={screen?.id ?? 'add'}
      locale={locale}
      screen={screen ?? null}
      rooms={rooms}
      cameras={list.data?.cameras ?? []}
      picks={
        picks
          ? {
              doors: list.data?.doors ?? [],
              scenes: list.data?.scenes ?? [],
              calendars: calendars.data?.accounts ?? null,
              calendarsFailed: calendars.isError,
            }
          : null
      }
      busy={actions.add.isPending || actions.update.isPending || actions.remove.isPending}
      onCancel={onDone}
      onAdd={async (input) => {
        const added = await actions.add.mutateAsync(input);
        onToast(interpolate(words.edit.added, { name: added.name }));
        onDone();
      }}
      onSave={async (input) => {
        const saved = await actions.update.mutateAsync(input);
        onToast(interpolate(words.edit.saved, { name: saved.name }));
        onDone();
      }}
      onRemove={async (target) => {
        await actions.remove.mutateAsync(target.id);
        onToast(interpolate(words.edit.removed, { name: target.name }));
        onDone();
      }}
    />
  );
}

/** What the owner may put on a screen besides its room; null on a box without them, or while adding one. */
interface PickChoices {
  doors: readonly HouseRoomScreenDoorOption[];
  scenes: readonly HouseRoomScreenSceneOption[];
  /** The owner's calendars; null while they load. */
  calendars: readonly HouseRoomScreenCalendarAccount[] | null;
  calendarsFailed: boolean;
}

/** A calendar choice as the form keeps it: its account and calendar, or empty for none. */
function calendarKey(pick: { connectionId: string; calendarId: string } | null | undefined): string {
  return pick ? `${pick.connectionId}\n${pick.calendarId}` : '';
}

function RoomScreenForm({
  locale,
  screen,
  rooms,
  cameras,
  picks,
  busy,
  onCancel,
  onAdd,
  onSave,
  onRemove,
}: {
  locale: string;
  screen: HouseRoomScreen | null;
  rooms: readonly { id: string; name: string }[];
  cameras: readonly { deviceId: string; name: string; roomName: string | null }[];
  picks: PickChoices | null;
  busy: boolean;
  onCancel: () => void;
  onAdd: (input: {
    code: string;
    name: string;
    roomId: string;
    cameraDeviceId: string | null;
  }) => Promise<void>;
  onSave: (input: {
    screenId: string;
    name: string;
    roomId?: string;
    cameraDeviceId: string | null;
    doorDeviceIds?: string[];
    sceneIds?: string[];
    calendar?: { connectionId: string; calendarId: string } | null;
  }) => Promise<void>;
  onRemove: (screen: HouseRoomScreen) => Promise<void>;
}) {
  const theme = useTheme();
  const all = houseRoomScreensWords(locale);
  const w = all.edit;
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(screen?.name ?? '');
  const [roomId, setRoomId] = useState(screen?.roomId ?? '');
  const [cameraId, setCameraId] = useState(screen?.cameraDeviceId ?? '');
  const [doorIds, setDoorIds] = useState<readonly string[]>(screen?.doorDeviceIds ?? []);
  const [sceneIds, setSceneIds] = useState<readonly string[]>(screen?.sceneIds ?? []);
  const [calendar, setCalendar] = useState(calendarKey(screen?.calendar));
  const [lettersProblem, setLettersProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const savedDoors = screen?.doorDeviceIds ?? [];
  const savedScenes = screen?.sceneIds ?? [];
  const savedCalendar = calendarKey(screen?.calendar);
  useUnsavedChanges(
    !sameDraft(
      { letters, name, roomId, cameraId, doorIds: doorIds.join(), sceneIds: sceneIds.join(), calendar },
      {
        letters: '',
        name: screen?.name ?? '',
        roomId: screen?.roomId ?? '',
        cameraId: screen?.cameraDeviceId ?? '',
        doorIds: savedDoors.join(),
        sceneIds: savedScenes.join(),
        calendar: savedCalendar,
      },
    ),
  );

  const inputStyle = {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    color: theme.colors.ink,
    fontSize: 15,
  } as const;

  const fail = (err: unknown) => {
    const text = roomScreenErrorText(err, locale);
    if (roomScreenLettersProblem(err)) setLettersProblem(text);
    else setProblem(text);
  };

  const submit = async () => {
    setProblem(null);
    setLettersProblem(null);
    const cleanName = roomScreenName(name);
    if (!screen && !roomScreenLettersComplete(letters)) return setLettersProblem(w.needLetters);
    if (!cleanName) return setProblem(w.needName);
    if (!roomId) return setProblem(w.needRoom);
    try {
      if (screen) {
        // Only what changed: a pick the house dropped meanwhile never stops the name or room from saving.
        const [connectionId, calendarId] = calendar.split('\n');
        await onSave({
          screenId: screen.id,
          name: cleanName,
          ...(roomId !== screen.roomId ? { roomId } : {}),
          cameraDeviceId: cameraId || null,
          ...(picks && doorIds.join() !== savedDoors.join() ? { doorDeviceIds: [...doorIds] } : {}),
          ...(picks && sceneIds.join() !== savedScenes.join() ? { sceneIds: [...sceneIds] } : {}),
          ...(picks && calendar !== savedCalendar
            ? { calendar: connectionId && calendarId ? { connectionId, calendarId } : null }
            : {}),
        });
      } else {
        await onAdd({ code: letters, name: cleanName, roomId, cameraDeviceId: cameraId || null });
      }
    } catch (err) {
      fail(err);
    }
  };

  const roomName = rooms.find((r) => r.id === screen?.roomId)?.name ?? screen?.roomName ?? null;
  const label = (text: string) => (
    <Text size={13} weight={600} color={theme.colors.mut}>
      {text}
    </Text>
  );

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 4 }}>
        <Text size={17} weight={700}>
          {screen ? screen.name : w.addTitle}
        </Text>
        {screen ? (
          screen.device ? (
            <Text size={13} color={theme.colors.mut}>
              {interpolate(w.device, { device: screen.device })}
            </Text>
          ) : null
        ) : (
          <Text size={13} color={theme.colors.mut}>
            {w.addSteps}
          </Text>
        )}
      </View>

      {problem ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {problem}
        </Text>
      ) : null}

      {screen ? null : (
        <View style={{ gap: 6 }}>
          {label(w.letters)}
          <TextInput
            style={[
              inputStyle,
              { letterSpacing: 4, borderColor: lettersProblem ? theme.colors.bad : theme.colors.line2 },
            ]}
            accessibilityLabel={w.letters}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            value={letters}
            onChangeText={(next) => {
              setLetters(roomScreenLettersInput(next));
              if (lettersProblem) setLettersProblem(null);
            }}
          />
          {lettersProblem ? (
            <Text size={12.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
              {lettersProblem}
            </Text>
          ) : null}
        </View>
      )}

      <View style={{ gap: 6 }}>
        {label(w.name)}
        <TextInput
          style={inputStyle}
          accessibilityLabel={w.name}
          placeholder={w.namePlaceholder}
          placeholderTextColor={theme.colors.mut}
          maxLength={40}
          value={name}
          onChangeText={setName}
        />
      </View>

      <View style={{ gap: 6 }}>
        {label(w.room)}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {rooms.map((room) => (
            <Button
              key={room.id}
              label={room.name}
              variant={roomId === room.id ? 'primary' : 'secondary'}
              accessibilityState={{ selected: roomId === room.id }}
              onPress={() => setRoomId(room.id)}
            />
          ))}
        </View>
      </View>

      {cameras.length > 0 ? (
        <View style={{ gap: 6 }}>
          {label(w.camera)}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Button
              label={w.noCamera}
              variant={cameraId === '' ? 'primary' : 'secondary'}
              accessibilityState={{ selected: cameraId === '' }}
              onPress={() => setCameraId('')}
            />
            {cameras.map((camera) => (
              <Button
                key={camera.deviceId}
                label={camera.name}
                variant={cameraId === camera.deviceId ? 'primary' : 'secondary'}
                accessibilityState={{ selected: cameraId === camera.deviceId }}
                onPress={() => setCameraId(camera.deviceId)}
              />
            ))}
          </View>
          <Text size={12.5} color={theme.colors.mut}>
            {w.cameraHint}
          </Text>
        </View>
      ) : null}

      {picks ? (
        <>
          <PickChips
            title={w.doors}
            hint={w.doorsHint}
            empty={w.noDoorOptions}
            max={HOUSE_ROOM_SCREEN_DOORS_MAX}
            maxWords={w.pickMax}
            labelWords={w.pickLabel}
            options={picks.doors.map((d) => ({
              id: d.deviceId,
              name: d.roomName ? `${d.name} · ${d.roomName}` : d.name,
              label: d.name,
            }))}
            picked={doorIds}
            onChange={setDoorIds}
          />
          <PickChips
            title={w.scenes}
            hint={w.scenesHint}
            empty={w.noSceneOptions}
            max={HOUSE_ROOM_SCREEN_SCENES_MAX}
            maxWords={w.pickMax}
            labelWords={w.pickLabel}
            options={picks.scenes.map((sc) => ({
              id: sc.sceneId,
              name: `${sc.name} · ${sc.roomName ?? w.wholeHouse}`,
              label: sc.name,
            }))}
            picked={sceneIds}
            onChange={setSceneIds}
          />
          <View style={{ gap: 6 }}>
            {label(w.calendar)}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Button
                label={w.noCalendar}
                variant={calendar === '' ? 'primary' : 'secondary'}
                accessibilityLabel={`${w.calendar}: ${w.noCalendar}`}
                accessibilityState={{ selected: calendar === '' }}
                onPress={() => setCalendar('')}
              />
              {/* The saved calendar stays a choice while the owner's calendars load or can't be read. */}
              {screen?.calendar &&
              !(picks.calendars ?? []).some((a) => a.connectionId === screen.calendar?.connectionId) ? (
                <Button
                  label={screen.calendar.name}
                  variant={calendar === savedCalendar ? 'primary' : 'secondary'}
                  accessibilityState={{ selected: calendar === savedCalendar }}
                  onPress={() => setCalendar(savedCalendar)}
                />
              ) : null}
              {(picks.calendars ?? []).flatMap((account) =>
                account.calendars.map((cal) => {
                  const key = calendarKey({ connectionId: account.connectionId, calendarId: cal.id });
                  return (
                    <Button
                      key={key}
                      label={interpolate(w.calendarOption, { calendar: cal.name, account: account.email })}
                      variant={calendar === key ? 'primary' : 'secondary'}
                      accessibilityState={{ selected: calendar === key }}
                      onPress={() => setCalendar(key)}
                    />
                  );
                }),
              )}
            </View>
            <Text size={12.5} color={theme.colors.mut}>
              {picks.calendarsFailed
                ? w.calendarsFailed
                : picks.calendars !== null && picks.calendars.length === 0
                  ? w.noCalendars
                  : w.calendarHint}
            </Text>
          </View>
        </>
      ) : null}

      <Text size={13} color={theme.colors.mut}>
        {picks ? w.whatItShowsPicks : w.whatItShows}
      </Text>

      <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
        <Button label={w.cancel} variant="secondary" onPress={onCancel} />
        <Button
          label={screen ? (busy ? w.saving : w.save) : busy ? w.adding : w.addButton}
          variant="primary"
          busy={busy}
          onPress={() => void submit()}
        />
      </View>

      {screen ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{w.thisScreen}</HouseSectionLabel>
          {asking ? (
            <View style={{ gap: 10 }}>
              <Text size={15} weight={600}>
                {interpolate(w.removeAsk, { name: screen.name })}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {roomScreenRemoveBody(screen.name, roomName, locale)}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
                <Button label={w.cancel} variant="secondary" onPress={() => setAsking(false)} />
                <Button
                  label={w.remove}
                  variant="primary"
                  busy={busy}
                  onPress={async () => {
                    setAsking(false);
                    try {
                      await onRemove(screen);
                    } catch (err) {
                      fail(err);
                    }
                  }}
                />
              </View>
            </View>
          ) : (
            <Row
              title={w.removeRow}
              sub={w.removeRowLine}
              action={w.remove}
              first
              onPress={() => setAsking(true)}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Doors or scenes for a screen, one chip each, in the order the owner chose them. At most `max`: the rest wait until
 * one is taken off.
 */
function PickChips({
  title,
  hint,
  empty,
  max,
  maxWords,
  labelWords,
  options,
  picked,
  onChange,
}: {
  title: string;
  hint: string;
  empty: string;
  max: number;
  maxWords: string;
  labelWords: string;
  options: readonly { id: string; name: string; label: string }[];
  picked: readonly string[];
  onChange: (next: readonly string[]) => void;
}) {
  const theme = useTheme();
  const full = picked.length >= max;
  return (
    <View style={{ gap: 6 }}>
      <Text size={13} weight={600} color={theme.colors.mut}>
        {title}
      </Text>
      {options.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {options.map((option) => {
            const on = picked.includes(option.id);
            return (
              <Button
                key={option.id}
                label={option.name}
                variant={on ? 'primary' : 'secondary'}
                accessibilityLabel={interpolate(labelWords, { name: option.label })}
                accessibilityState={{ selected: on, disabled: !on && full }}
                disabled={!on && full}
                onPress={() =>
                  onChange(on ? picked.filter((id) => id !== option.id) : [...picked, option.id])
                }
              />
            );
          })}
        </View>
      ) : null}
      <Text size={12.5} color={theme.colors.mut}>
        {options.length === 0 ? empty : full ? `${hint} ${interpolate(maxWords, { count: max })}` : hint}
      </Text>
    </View>
  );
}
