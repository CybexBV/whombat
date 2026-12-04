/**
 * The House screen's later parts on the phone: the alarm card, scene tiles and rows, what needs a look, People, your own
 * sharing, and camera stills in a room. The words and rules are the client's, shared with the web.
 */
import { initialsFor, toneFor } from '@whombat/avatars';
import {
  formatHouseTime,
  type HouseAlertLine,
  houseAlarmTileDoor,
  houseAlarmWords,
  houseAlertLines,
  houseMySharingStatus,
  housePeopleAvailable,
  housePeopleInOrder,
  housePeopleWords,
  housePersonLine,
  housePersonName,
  houseRoomScenesInOrder,
  houseSceneLine,
  houseSceneName,
  houseScenesWords,
  houseTileRefKey,
} from '@whombat/client/house';
import {
  type HouseSceneRunner,
  useHouseAlarmCardView,
  useHouseScenesList,
} from '@whombat/client/house/react';
import {
  houseCameraDataUrl,
  useHouseCameraImage,
  useHousePresence,
  useSessionProtocol,
} from '@whombat/client/react';
import type {
  HouseDoorActionKind,
  HouseDoorSummary,
  HouseOverview,
  HousePersonPresence,
  HouseRoomSceneSummary,
  HouseTile,
  HouseTileRef,
  ProjectedHouseDevice,
} from '@whombat/core';
import type { ReactNode } from 'react';
import { Image, View } from 'react-native';
import { HumanAvatar } from '../../avatars/Avatars';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Camera, type LucideIcon, Moon, Power, Settings, ShieldCheck, Sparkles, Sun } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { doorIconComponent, HouseSectionLabel } from './HouseIcons';

const SCENE_ICONS: Record<string, LucideIcon> = { sun: Sun, moon: Moon, power: Power };

/** A scene's icon: the reference's sun and moon, a power button for All off, else a sparkle. */
export function sceneIconComponent(icon?: string | null): LucideIcon {
  return (icon ? SCENE_ICONS[icon] : undefined) ?? Sparkles;
}

/** A scene on the For you row: its icon, name, what it sets, and Run. */
export function HouseSceneTile({
  tile,
  locale,
  width,
  editing,
  stale,
  busy,
  onRun,
  corner,
}: {
  tile: Extract<HouseTile, { kind: 'scene' }>;
  locale: string;
  /** The For you row's tile width: a number, or a share of the row before it is measured. */
  width: number | `${number}%`;
  editing: boolean;
  stale: boolean;
  busy: boolean;
  onRun: () => void;
  /** What sits in the top corner while the row is being changed: its remove button. */
  corner: ReactNode;
}) {
  const theme = useTheme();
  const w = houseScenesWords(locale);
  const name = houseSceneName(tile, locale);
  const Icon = sceneIconComponent(tile.icon);
  return (
    <View
      style={{
        width,
        minHeight: 112,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        opacity: tile.stale || stale ? 0.55 : 1,
        padding: 12,
        gap: 8,
        justifyContent: 'space-between',
      }}
    >
      <View
        style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, flex: 1, minWidth: 0 }}>
          <View
            style={{
              width: 30,
              height: 30,
              borderRadius: 9,
              backgroundColor: theme.colors.sf2,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon size={17} color={theme.colors.ink2} strokeWidth={1.8} />
          </View>
          <Text size={14} weight={600} lh={1.2} numberOfLines={2} style={{ flex: 1 }}>
            {name}
          </Text>
        </View>
        {editing ? corner : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <Text size={13} color={theme.colors.mut} style={{ flex: 1 }} numberOfLines={2}>
          {houseSceneLine(tile, locale)}
        </Text>
        {!editing ? (
          <Button
            label={w.run}
            accessibilityLabel={w.runNamed.replace('{name}', name)}
            variant="secondary"
            disabled={stale || tile.stale || !tile.canAct}
            busy={busy}
            onPress={onRun}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The house's alerts as the reference shows the warm freezer: what, since when, and Show. */
export function HouseAlertList({
  overview,
  locale,
  timeZone,
  onShow,
}: {
  overview: Pick<HouseOverview, 'alerts'>;
  locale: string;
  timeZone: string;
  onShow: (line: HouseAlertLine) => void;
}) {
  const theme = useTheme();
  const lines = houseAlertLines(overview.alerts, locale, { timeZone });
  if (lines.length === 0) return null;
  const w = housePeopleWords(locale).alerts;
  return (
    <View style={{ gap: 10 }}>
      {lines.map((line) => (
        <View
          key={line.id}
          accessibilityRole={line.urgent ? 'alert' : undefined}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            paddingHorizontal: 14,
            paddingVertical: 12,
            borderRadius: 14,
            backgroundColor: theme.colors.sf,
            borderWidth: 1,
            borderColor: theme.colors.line,
            borderLeftWidth: 3,
            borderLeftColor: line.urgent ? theme.colors.bad : theme.colors.warn,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text size={15} weight={600}>
              {line.title}
            </Text>
            <Text size={13.5} color={theme.colors.mut}>
              {line.detail}
            </Text>
          </View>
          {line.roomId ? (
            <Button
              label={w.show}
              accessibilityLabel={`${w.show}: ${line.title}`}
              variant="secondary"
              onPress={() => onShow(line)}
            />
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** People: who is home, the viewer first, and a way to their own sharing. */
export function HousePeopleSection({
  people,
  meId,
  locale,
  onOpenMine,
}: {
  people: readonly HousePersonPresence[] | undefined;
  meId: string | null | undefined;
  locale: string;
  onOpenMine: () => void;
}) {
  const theme = useTheme();
  if (!people || people.length === 0) return null;
  const w = housePeopleWords(locale);
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text size={16.5} weight={700} accessibilityRole="header">
          {w.people}
        </Text>
        <Button label={w.yourSharing} variant="secondary" onPress={onOpenMine} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {housePeopleInOrder(people, meId).map((person) => {
          const name = housePersonName(person);
          const line = housePersonLine(person, locale);
          const off = person.status !== 'home' && person.status !== 'away';
          return (
            <View
              key={person.principalId}
              accessible
              accessibilityLabel={`${name}, ${line}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 9,
                minHeight: 44,
                paddingVertical: 5,
                paddingLeft: 5,
                paddingRight: 14,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: theme.colors.line,
                backgroundColor: theme.colors.sf,
                opacity: off ? 0.7 : 1,
                maxWidth: '100%',
              }}
            >
              <HumanAvatar initials={initialsFor(name)} tone={toneFor(person.principalId)} size={32} />
              <View style={{ flexShrink: 1 }}>
                <Text size={14} weight={600} lh={1.2} numberOfLines={1}>
                  {name}
                </Text>
                <Text size={12.5} color={theme.colors.mut} lh={1.25} numberOfLines={1}>
                  {line}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** The alarm on the House screen: its state with a live countdown, what set it off, and the buttons it offers now. */
export function HouseAlarmCard({
  burrow,
  door,
  locale,
  busy,
  canChangeSettings,
  onCommand,
  onSettings,
}: {
  burrow: string;
  door: HouseDoorSummary;
  locale: string;
  busy: boolean;
  canChangeSettings: boolean;
  onCommand: (command: HouseDoorActionKind, asksFirst: boolean) => void;
  onSettings: () => void;
}) {
  const theme = useTheme();
  const view = useHouseAlarmCardView(door, locale, burrow);
  const w = houseAlarmWords(locale);
  const edge =
    view.tone === 'bad' ? theme.colors.bad : view.tone === 'warn' ? theme.colors.warn : theme.colors.line2;
  const noteColor = view.tone === 'calm' ? theme.colors.mut : theme.colors.warnText;
  return (
    <View
      accessibilityRole={view.tone === 'bad' ? 'alert' : undefined}
      style={{
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 12,
        backgroundColor: theme.colors.sf,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderLeftWidth: 3,
        borderLeftColor: edge,
        opacity: door.stale || !door.available ? 0.55 : 1,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            backgroundColor: theme.colors.sf2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ShieldCheck size={18} color={theme.colors.ink2} strokeWidth={1.8} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={14.5} weight={600} numberOfLines={1}>
            {door.name}
          </Text>
          <Text size={12.5} color={noteColor}>
            {view.line}
          </Text>
          {view.notes.map((note) => (
            <Text key={note} size={12.5} color={theme.colors.warnText}>
              {note}
            </Text>
          ))}
        </View>
        {canChangeSettings ? (
          <Touchable
            onPress={onSettings}
            feedback="wash"
            ringRadius={10}
            accessibilityRole="button"
            accessibilityLabel={w.card.settings}
            style={{
              minWidth: 44,
              minHeight: 44,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.line2,
              backgroundColor: theme.colors.sf,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Settings size={18} color={theme.colors.ink2} strokeWidth={1.8} />
          </Touchable>
        ) : null}
      </View>
      {view.actions.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {view.actions.map((action) => (
            <Button
              key={action.kind}
              label={action.label}
              variant={action.kind === 'disarm' && view.tone !== 'calm' ? 'primary' : 'secondary'}
              disabled={view.disabled || busy}
              style={{ flexGrow: 1 }}
              onPress={() => onCommand(action.kind, action.asksFirst)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * An alarm pinned to For you: the card's state line and its first button, by the card's rules. So it never offers to
 * arm an alarm that is armed, counting down or going off, and Disarm asks first.
 */
export function HouseAlarmTile({
  burrow,
  tile,
  doors,
  locale,
  width,
  editing,
  busy,
  pending,
  removeButton,
  onCommand,
}: {
  burrow: string;
  tile: Extract<HouseTile, { kind: 'door' }>;
  doors: readonly HouseDoorSummary[];
  locale: string;
  width: number | `${number}%`;
  editing: boolean;
  busy: boolean;
  pending: boolean;
  /** For you's remove button, drawn while it is being changed. */
  removeButton: ReactNode;
  onCommand: (command: HouseDoorActionKind, asksFirst: boolean) => void;
}) {
  const theme = useTheme();
  const door = houseAlarmTileDoor(tile, doors);
  const view = useHouseAlarmCardView(door, locale, burrow);
  const action = view.actions[0];
  const DoorIcon = doorIconComponent(tile.doorKind, null);
  return (
    <View
      style={{
        width,
        minHeight: 112,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        opacity: door.stale || !door.available ? 0.55 : 1,
        padding: 12,
        gap: 8,
        justifyContent: 'space-between',
      }}
    >
      <View
        style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, flex: 1, minWidth: 0 }}>
          <View
            style={{
              width: 30,
              height: 30,
              borderRadius: 9,
              backgroundColor: theme.colors.sf2,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <DoorIcon size={17} color={theme.colors.ink2} strokeWidth={1.8} />
          </View>
          <Text size={14} weight={600} lh={1.2} numberOfLines={2} style={{ flex: 1 }}>
            {tile.name}
          </Text>
        </View>
        {editing ? removeButton : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <Text
          size={13}
          color={view.tone === 'calm' ? theme.colors.mut : theme.colors.warnText}
          style={{ flex: 1 }}
        >
          {view.line}
        </Text>
        {!editing && action ? (
          <Button
            label={action.label}
            variant={action.kind === 'disarm' && view.tone !== 'calm' ? 'primary' : 'secondary'}
            disabled={view.disabled || busy}
            busy={pending}
            onPress={() => onCommand(action.kind, action.asksFirst)}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The viewer’s own sharing: how it stands now, and why phones don’t share Home or Away yet. */
export function HouseMySharingSheet({
  burrow,
  visible,
  locale,
  onClose,
}: {
  burrow: string;
  visible: boolean;
  locale: string;
  onClose: () => void;
}) {
  const w = housePeopleWords(locale);
  return (
    <Sheet visible={visible} onClose={onClose} label={w.me.title}>
      {visible ? <MySharingBody burrow={burrow} locale={locale} /> : null}
    </Sheet>
  );
}

function MySharingBody({ burrow, locale }: { burrow: string; locale: string }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const w = housePeopleWords(locale);
  const presence = useHousePresence({ params: { burrow } });
  const me = presence.data?.me ?? null;
  const sharing = me ? houseMySharingStatus(me, locale) : null;
  return (
    <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
      <View>
        <Text size={22} weight={700}>
          {w.me.title}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {w.me.subtitle}
        </Text>
      </View>
      {!me ? (
        <Text size={14} color={theme.colors.mut}>
          {presence.error ? w.errors.failed : t('house.loading')}
        </Text>
      ) : (
        // No app reports Home or Away yet, so there is no switch to share it until one can.
        <View>
          <Text size={15} weight={600}>
            {sharing?.status}
          </Text>
          {sharing?.why ? (
            <Text size={13.5} color={theme.colors.mut}>
              {sharing.why}
            </Text>
          ) : null}
        </View>
      )}
    </SheetScrollView>
  );
}

/** A room's scenes in its sheet: its own first, its All off last, each with Run. */
export function HouseRoomScenes({
  scenes,
  locale,
  disabled,
  runner,
}: {
  scenes: readonly HouseRoomSceneSummary[] | undefined;
  locale: string;
  disabled: boolean;
  runner: HouseSceneRunner;
}) {
  const theme = useTheme();
  if (!runner.available || !scenes || scenes.length === 0) return null;
  const w = houseScenesWords(locale);
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{w.title}</HouseSectionLabel>
      <View>
        {houseRoomScenesInOrder(scenes).map((scene, idx) => {
          const name = houseSceneName(scene, locale);
          return (
            <View
              key={scene.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingVertical: 10,
                borderTopWidth: idx === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600}>
                  {name}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {houseSceneLine(scene, locale, { inRoom: true })}
                </Text>
              </View>
              <Button
                label={w.run}
                accessibilityLabel={w.runNamed.replace('{name}', name)}
                variant="secondary"
                disabled={disabled || scene.stale || !scene.canAct}
                busy={runner.busy(scene.id)}
                onPress={() => void runner.run(scene.id, name)}
              />
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** One camera's still: fetched when the room opens, with when it was taken and a way to get a new one. */
function CameraStill({
  burrow,
  capabilityId,
  name,
  locale,
}: {
  burrow: string;
  capabilityId: string;
  name: string;
  locale: string;
}) {
  const theme = useTheme();
  const w = housePeopleWords(locale).still;
  const image = useHouseCameraImage({ params: { burrow, capabilityId }, query: { size: 640 } });
  return (
    <View style={{ gap: 8, paddingVertical: 6 }}>
      {image.data ? (
        <Image
          source={{ uri: houseCameraDataUrl(image.data) }}
          accessibilityLabel={w.alt.replace('{name}', name)}
          resizeMode="cover"
          style={{
            width: '100%',
            aspectRatio: 16 / 9,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf2,
          }}
        />
      ) : (
        <View
          style={{
            width: '100%',
            aspectRatio: 16 / 9,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {image.error ? w.failed : w.loading}
          </Text>
        </View>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Camera size={14} color={theme.colors.mut} strokeWidth={1.8} />
        <Text size={12.5} color={theme.colors.mut} style={{ flex: 1 }}>
          {image.data?.takenAt
            ? w.takenAt.replace('{when}', formatHouseTime(image.data.takenAt, { locale }))
            : name}
        </Text>
        <Button
          label={w.refresh}
          variant="secondary"
          busy={image.isFetching}
          onPress={() => void image.refetch()}
        />
      </View>
    </View>
  );
}

/** The stills of a room's cameras, when the box knows camera stills and the room has any. */
export function HouseRoomStills({
  burrow,
  devices,
  locale,
}: {
  burrow: string;
  devices: readonly ProjectedHouseDevice[];
  locale: string;
}) {
  const protocol = useSessionProtocol();
  if (!housePeopleAvailable(protocol)) return null;
  const cameras = devices.flatMap((device) =>
    device.capabilities.filter((c) => c.kind === 'camera' && c.available).map((cap) => ({ device, cap })),
  );
  if (cameras.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{housePeopleWords(locale).still.title}</HouseSectionLabel>
      {cameras.map(({ device, cap }) => (
        <CameraStill key={cap.id} burrow={burrow} capabilityId={cap.id} name={device.name} locale={locale} />
      ))}
    </View>
  );
}

/** Scenes the owner can pin to the For you row, in the Add to For you sheet. */
export function HousePickScenes({
  burrow,
  overview,
  locale,
  query,
  full,
  pinLabel,
  onPin,
}: {
  burrow: string;
  overview: Pick<HouseOverview, 'forYou'>;
  locale: string;
  query: string;
  full: boolean;
  pinLabel: string;
  onPin: (ref: HouseTileRef) => void;
}) {
  const theme = useTheme();
  const list = useHouseScenesList(burrow);
  const pinned = new Set(
    overview.forYou.map((tile) =>
      tile.kind === 'scene' ? houseTileRefKey({ kind: 'scene', sceneId: tile.sceneId }) : '',
    ),
  );
  const q = query.trim().toLowerCase();
  const kind = houseScenesWords(locale).kind;
  const options = list.scenes.filter((scene) => {
    if (pinned.has(houseTileRefKey({ kind: 'scene', sceneId: scene.id }))) return false;
    return !q || houseSceneName(scene, locale).toLowerCase().includes(q);
  });
  if (options.length === 0) return null;
  return (
    <View>
      {options.map((scene) => (
        <View
          key={scene.id}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingVertical: 10,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={15} weight={600}>
              {houseSceneName(scene, locale)}
            </Text>
            <Text size={12.5} color={theme.colors.mut}>
              {[kind, scene.roomName].filter(Boolean).join(' · ')}
            </Text>
          </View>
          <Button
            label={pinLabel}
            variant="secondary"
            disabled={full}
            onPress={() => onPin({ kind: 'scene', sceneId: scene.id })}
          />
        </View>
      ))}
    </View>
  );
}
