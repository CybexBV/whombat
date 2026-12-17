import {
  DASH_ALERT_LIMIT,
  DASH_ALERT_MINUTES,
  DASH_POWER_WATTS,
  DASH_TILE_ICONS,
  DASH_TILE_TAPS,
  DASH_TILE_TONES,
  type DashboardSection,
  type DashDraft,
  type DashEdit,
  type DashShowWhen,
  type DashWidth,
  dashGroupOf,
  dashGroups,
  dashPageShowWhen,
  dashWidthsFor,
  type HomeDashboardWords,
} from '@whombat/client/home-box-app';
import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField } from '../../../ui/formField';
import { ChevronRight, Eye } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { DashMenu } from './parts';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/** When a widget shows (Home API 2.38), from a menu as the mock's edit row; every widget shows while editing. */
export function ShowWhen({
  e,
  choices,
  when,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  choices: readonly DashShowWhen[];
  when: DashShowWhen | null;
  onChange: (when: DashShowWhen | null) => void;
}) {
  const theme = useTheme();
  const now = when ? e.when[when] : e.when.always;
  return (
    <View style={{ gap: 4 }}>
      <DashMenu
        label={`${e.showWhen}: ${now}`}
        title={e.showWhen}
        items={[
          { id: 'always', title: e.when.always, checked: when === null, onPick: () => onChange(null) },
          ...choices.map((x) => ({
            id: x,
            title: e.when[x],
            checked: when === x,
            onPick: () => onChange(x),
          })),
        ]}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 12,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Eye size={17} color={theme.colors.ink2} />
        <Text size={14} color={theme.colors.ink2} numberOfLines={1} style={{ flex: 1 }}>
          {now}
        </Text>
        <ChevronRight size={16} color={theme.colors.mut} />
      </DashMenu>
      {when ? (
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {e.showWhenHint}
        </Text>
      ) : null}
    </View>
  );
}

/** One choice from a menu, drawn as Show when's row: its name, what it is now, and a chevron. */
function MenuRow<T extends string>({
  label,
  value,
  choices,
  onPick,
}: {
  label: string;
  value: T;
  choices: readonly { id: T; title: string }[];
  onPick: (id: T) => void;
}) {
  const theme = useTheme();
  const now = choices.find((c) => c.id === value)?.title ?? '';
  return (
    <DashMenu
      label={`${label}: ${now}`}
      title={label}
      items={choices.map((c) => ({
        id: c.id,
        title: c.title,
        checked: c.id === value,
        onPick: () => onPick(c.id),
      }))}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={14} weight={600} color={theme.colors.ink2}>
        {label}
      </Text>
      <Text size={14} color={theme.colors.ink2} numberOfLines={1} style={{ flex: 1, textAlign: 'right' }}>
        {now}
      </Text>
      <ChevronRight size={16} color={theme.colors.mut} />
    </DashMenu>
  );
}

/** The columns a width sample draws: Wide two of three, the rest equal parts of the row. */
const SAMPLE: Record<DashWidth, number[]> = {
  small: [1, 1, 1, 1],
  third: [1, 1, 1],
  half: [1, 1],
  wide: [2, 1],
  full: [1],
};

/** A widget's layout, as the mock's: its width on larger screens, its section and when it shows (Home API 2.39). */
export function LayoutPanel({
  e,
  draft,
  index,
  sec,
  width,
  edit,
}: {
  e: HomeDashboardWords['edit'];
  draft: DashDraft;
  index: number;
  sec: DashboardSection;
  width: DashWidth;
  edit: (a: DashEdit) => void;
}) {
  const theme = useTheme();
  const sections = draft.pages[draft.page]?.sections ?? [];
  const groups = dashGroups(sections);
  const group = dashGroupOf(sections, index);
  return (
    <View
      style={{
        gap: 10,
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.bg,
      }}
    >
      <Text size={15} weight={600}>
        {e.layout}
      </Text>
      <Text size={13} color={theme.colors.mut}>
        {e.width}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {dashWidthsFor(sec.kind).map((x) => {
          const on = x === width;
          return (
            <Touchable
              key={x}
              accessibilityRole="button"
              accessibilityLabel={e.widths[x]}
              accessibilityState={{ selected: on }}
              onPress={() => edit({ type: 'sectionWidth', index, width: x })}
              feedback="wash"
              ringRadius={10}
              style={{
                flexGrow: 1,
                flexBasis: 64,
                minHeight: 64,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                padding: 6,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: on ? theme.colors.brand : theme.colors.line,
                backgroundColor: on ? theme.colors.sel : theme.colors.sf,
              }}
            >
              <View style={{ flexDirection: 'row', gap: 3, width: '90%' }}>
                {SAMPLE[x].map((flex, j) => (
                  <View
                    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing of columns
                    key={j}
                    style={{
                      flex,
                      height: 22,
                      borderRadius: 4,
                      backgroundColor: j === 0 ? theme.colors.ink2 : theme.colors.line,
                    }}
                  />
                ))}
              </View>
              <Text size={13} weight={on ? 600 : 400}>
                {e.widths[x]}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {groups.length > 1 ? (
        <MenuRow
          label={e.inSection}
          value={String(group)}
          choices={groups.map((g) => ({ id: String(g.heading), title: g.title ?? e.noSection }))}
          onPick={(id) => edit({ type: 'sectionGroup', index, heading: Number(id) })}
        />
      ) : null}
      {draft.widgets ? (
        <ShowWhen
          e={e}
          choices={dashPageShowWhen(draft)}
          when={sec.showWhen ?? null}
          onChange={(when) => edit({ type: 'sectionShowWhen', index, when })}
        />
      ) : null}
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {e.layoutHint}
      </Text>
    </View>
  );
}

/** The settings of a 2.39 widget: a clock's format, a tile's look and tap, an alert's limits, a power filter's. */
export function WidgetSettings({
  canTap,
  e,
  sec,
  rooms,
  set,
}: {
  e: HomeDashboardWords['edit'];
  canTap: boolean;
  sec: DashboardSection;
  rooms: readonly { id: string; name: string }[];
  set: (set: Extract<DashEdit, { type: 'sectionSet' }>['set']) => void;
}) {
  switch (sec.kind) {
    case 'clock':
      return (
        <View style={{ flexDirection: 'row', gap: 8 }} accessibilityLabel={e.timeFormat}>
          <Button
            label={e.hour24}
            variant={sec.hour12 ? 'secondary' : 'primary'}
            accessibilityState={{ selected: !sec.hour12 }}
            onPress={() => set({ hour12: false })}
          />
          <Button
            label={e.hour12}
            variant={sec.hour12 ? 'primary' : 'secondary'}
            accessibilityState={{ selected: !!sec.hour12 }}
            onPress={() => set({ hour12: true })}
          />
        </View>
      );
    case 'tile':
      return (
        <View style={{ gap: 8 }}>
          <MenuRow
            label={e.icon}
            value={sec.icon ?? 'switch'}
            choices={DASH_TILE_ICONS.map((x) => ({ id: x, title: e.icons[x] }))}
            onPick={(icon) => set({ icon })}
          />
          <MenuRow
            label={e.tone}
            value={sec.tone ?? 'amber'}
            choices={DASH_TILE_TONES.map((x) => ({ id: x, title: e.tones[x] }))}
            onPick={(tone) => set({ tone })}
          />
          <MenuRow
            label={e.tap}
            value={canTap ? (sec.tap ?? 'control') : 'details'}
            choices={DASH_TILE_TAPS.filter((x) => canTap || x === 'details').map((x) => ({
              id: x,
              title: e.taps[x],
            }))}
            onPick={(tap) => set({ tap })}
          />
        </View>
      );
    case 'alerts':
      return (
        <View style={{ gap: 8 }}>
          {sec.humidity ? (
            <NumberSetting
              key={`limit-${sec.limit}`}
              e={e}
              label={e.limit}
              value={sec.limit ?? DASH_ALERT_LIMIT}
              min={0}
              max={100}
              onChange={(limit) => set({ limit })}
            />
          ) : null}
          {sec.contacts ? (
            <NumberSetting
              key={`minutes-${sec.minutes}`}
              e={e}
              label={e.minutes}
              value={sec.minutes ?? DASH_ALERT_MINUTES}
              min={0}
              max={1440}
              whole
              onChange={(minutes) => set({ minutes })}
            />
          ) : null}
        </View>
      );
    case 'power_filter':
      return (
        <View style={{ gap: 8 }}>
          <NumberSetting
            key={`watts-${sec.watts}`}
            e={e}
            label={e.watts}
            value={sec.watts ?? DASH_POWER_WATTS}
            min={0}
            max={10_000_000}
            onChange={(watts) => set({ watts })}
          />
          <MenuRow
            label={e.room}
            value={sec.room ?? ''}
            choices={[
              { id: '', title: e.anyRoom },
              ...rooms.map((r) => ({ id: r.id, title: r.name })),
              ...(sec.room && !rooms.some((r) => r.id === sec.room)
                ? [{ id: sec.room, title: sec.room }]
                : []),
            ]}
            onPick={(room) => set({ room: room || null })}
          />
        </View>
      );
    default:
      return null;
  }
}

/** A number a widget keeps, saved when it is one in range. */
function NumberSetting({
  e,
  label,
  value,
  min,
  max,
  whole = false,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  label: string;
  value: number;
  min: number;
  max: number;
  whole?: boolean;
  onChange: (value: number) => void;
}) {
  const theme = useTheme();
  const [text, setText] = useState(String(value));
  const n = Number(text.replace(',', '.'));
  const bad =
    text.trim() === '' || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n));
  return (
    <View style={{ gap: 4 }}>
      <FormField
        label={label}
        value={text}
        onChangeText={setText}
        onEndEditing={() => {
          if (!bad && n !== value) onChange(n);
        }}
        keyboardType={whole ? 'number-pad' : 'numbers-and-punctuation'}
      />
      {bad ? (
        <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {fill(e.numberBad, { min, max })}
        </Text>
      ) : null}
    </View>
  );
}
