/**
 * The Chat tab's rooms as a list (Whombat members-channels.md; app members-channels.md), as the web's sidebar lists
 * them under Chat: Private with its lock first for the owner, then each channel — the `#` in mono, the name, a small lock
 * on a channel only the people picked see (for the owner and admins, who pick them), a breathing dot while the assistant
 * works there, a count pill (`btn` on `btnfg`, mono) when something is new or `@n` on `brand` when the viewer was mentioned — and
 * New channel last for the owner and admins. The name is bold while something is new. A row is the list's row (52dp,
 * the hairline from where the words start, the chevron of a row that opens a page); held, it opens the room's menu:
 * iOS's own on an iPhone, a sheet elsewhere.
 */
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { NativeMenuSpec } from '../data/nativeMenu';
import { type RoomEntry, roomLabel } from '../data/rooms';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Lock, Plus } from './icons';
import { RowChevron } from './ListRow';
import { hasNativeMenu, MenuSheet, NativeMenu } from './nativeMenu';
import { useBottomRoom } from './screenBottom';
import { Touchable } from './Touchable';
import { WorkingDot } from './workingDot';

const SIDE = 16;
/** The sign before a room's name: as wide as the lock, so the names line up. */
const GLYPH = 20;
const GLYPH_GAP = 12;
/** Room between the top row's hairline and the first room, so the list doesn't start on the line. */
const LIST_TOP = 8;

export function RoomList({
  rooms,
  onOpen,
  menuOf,
  onPick,
}: {
  rooms: readonly RoomEntry[];
  /** A room was tapped: it opens, or New channel's sheet does. */
  onOpen: (room: RoomEntry) => void;
  /** A room's menu, or null when it has none. */
  menuOf: (room: RoomEntry) => NativeMenuSpec | null;
  onPick: (room: RoomEntry, id: string) => void;
}) {
  const { t } = useMobileT();
  const bottomRoom = useBottomRoom();
  // Elsewhere than iPhone a room's menu is a sheet, for the room it was opened on.
  const [menuFor, setMenuFor] = useState<{ room: RoomEntry; spec: NativeMenuSpec } | null>(null);
  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        accessibilityLabel={t('rooms.label')}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingTop: LIST_TOP, paddingBottom: bottomRoom }}
        showsVerticalScrollIndicator={false}
      >
        {rooms.map((room) => (
          <RoomRow
            key={room.key}
            room={room}
            spec={menuOf(room)}
            onOpen={onOpen}
            onPick={onPick}
            onMenu={(spec) => setMenuFor({ room, spec })}
          />
        ))}
      </ScrollView>
      {hasNativeMenu ? null : (
        <MenuSheet
          spec={menuFor?.spec ?? null}
          visible={menuFor !== null}
          label={menuFor?.room.label ?? t('rooms.label')}
          onClose={() => setMenuFor(null)}
          onPick={(id) => {
            const target = menuFor;
            setMenuFor(null);
            if (target) onPick(target.room, id);
          }}
        />
      )}
    </View>
  );
}

function RoomRow({
  room,
  spec,
  onOpen,
  onPick,
  onMenu,
}: {
  room: RoomEntry;
  spec: NativeMenuSpec | null;
  onOpen: (room: RoomEntry) => void;
  onPick: (room: RoomEntry, id: string) => void;
  onMenu: (spec: NativeMenuSpec) => void;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const assistant = useTheAgentHere()?.name ?? '';
  const isNew = room.kind === 'new';
  const fresh = room.unread > 0 || room.mentions > 0;
  const items = spec ? spec.sections.flat() : [];
  const row = (
    <Touchable
      onPress={() => onOpen(room)}
      {...(spec && !hasNativeMenu ? { onLongPress: () => onMenu(spec) } : null)}
      feedback="wash"
      accessibilityRole="button"
      accessibilityLabel={roomLabel(room, rawLocale, assistant)}
      // Screen readers can't hold: the menu's choices are the row's actions.
      accessibilityActions={items.map((i) => ({ name: i.id, label: i.title }))}
      onAccessibilityAction={(e) => onPick(room, e.nativeEvent.actionName)}
      style={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingLeft: SIDE }}
    >
      <View style={{ width: GLYPH, alignItems: 'center', marginRight: GLYPH_GAP }}>
        {room.kind === 'private' ? (
          <Lock size={16} color={theme.colors.mut} strokeWidth={1.9} />
        ) : isNew ? (
          <Plus size={17} color={theme.colors.mut} strokeWidth={1.9} />
        ) : (
          <Text size={16} mono weight={500} color={theme.colors.mut}>
            #
          </Text>
        )}
      </View>
      <View
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 52,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingVertical: 10,
          paddingRight: SIDE,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.line,
        }}
      >
        <Text
          size={16}
          weight={fresh ? 600 : 400}
          color={isNew ? theme.colors.mut : theme.colors.ink}
          numberOfLines={1}
          style={{ flexShrink: 1 }}
        >
          {room.kind === 'channel' ? room.channel.name : room.label}
        </Text>
        {room.kind === 'channel' && room.locked ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Lock size={13} color={theme.colors.mut} strokeWidth={1.9} />
          </View>
        ) : null}
        <View style={{ flex: 1 }} />
        {room.working ? <WorkingDot /> : null}
        {fresh ? <CountPill room={room} /> : null}
        {isNew ? null : <RowChevron />}
      </View>
    </Touchable>
  );
  return hasNativeMenu && spec ? (
    <NativeMenu spec={spec} onPick={(id) => onPick(room, id)}>
      {row}
    </NativeMenu>
  ) : (
    row
  );
}

/** What is new in a room: `@n` when the viewer was mentioned, else the count. The row's label says it. */
function CountPill({ room }: { room: RoomEntry }) {
  const theme = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        minWidth: 20,
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 999,
        alignItems: 'center',
        // A mention in the brand colour, as on the web, so it stands out from a plain count.
        backgroundColor: room.mentions > 0 ? theme.colors.brand : theme.colors.btn,
      }}
    >
      <Text size={11} mono weight={500} color={theme.colors.btnfg}>
        {room.mentions > 0 ? `@${room.mentions}` : room.unread > 99 ? '99+' : String(room.unread)}
      </Text>
    </View>
  );
}
