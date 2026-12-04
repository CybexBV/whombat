/**
 * Room screens in House settings on the phone: the rows (each screen, what it shows, Change; Add a room screen while
 * another fits) and the page that adds one with the six letters the tablet shows, or changes its name, room and camera
 * still and removes it. Owner only, as all of House settings; hidden when the box has no room screens.
 */
import {
  formatRoomScreenLine,
  HOUSE_ROOM_SCREENS_MAX,
  houseRoomScreensWords,
  roomScreenErrorText,
  roomScreenLettersComplete,
  roomScreenLettersInput,
  roomScreenLettersProblem,
  roomScreenName,
  roomScreenRemoveBody,
} from '@whombat/client/house-room-screens';
import { useHouseRoomScreenActions, useHouseRoomScreens } from '@whombat/client/house-room-screens/react';
import type { HouseRoomScreen } from '@whombat/core';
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

function RoomScreenForm({
  locale,
  screen,
  rooms,
  cameras,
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
  const [lettersProblem, setLettersProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  useUnsavedChanges(
    !sameDraft(
      { letters, name, roomId, cameraId },
      {
        letters: '',
        name: screen?.name ?? '',
        roomId: screen?.roomId ?? '',
        cameraId: screen?.cameraDeviceId ?? '',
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
        await onSave({
          screenId: screen.id,
          name: cleanName,
          ...(roomId !== screen.roomId ? { roomId } : {}),
          cameraDeviceId: cameraId || null,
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

      <Text size={13} color={theme.colors.mut}>
        {w.whatItShows}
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
