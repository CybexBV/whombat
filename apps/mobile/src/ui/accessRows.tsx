/**
 * Who sees what, as rows (members-channels.md): a labelled card of rows — a face or a `#`, a name and a line under it,
 * then a switch, or a quiet word (“Always”, “Everyone”, “Open to everyone”) where the switch can't change anything. A
 * channel's Who can see it and the channels picked for someone use the same rows, so both sides read alike. Each row is
 * at least 56dp and its switch a 44dp target.
 */
import type { ReactNode } from 'react';
import { Switch, View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { SectionLabel } from './primitives';
import { switchColors } from './switchColors';

/** A labelled card of rows, with a plain line under it. */
export function AccessGroup({
  label,
  note,
  children,
}: {
  label: string;
  note?: string | null;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <SectionLabel>{label.toUpperCase()}</SectionLabel>
      <View
        style={{
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
      {note ? (
        <Text
          size={12.5}
          lh={1.4}
          color={theme.colors.mut}
          accessibilityLiveRegion="polite"
          style={{ paddingHorizontal: 6, paddingTop: 4 }}
        >
          {note}
        </Text>
      ) : null}
    </View>
  );
}

export function AccessRow({
  first,
  mark,
  title,
  line,
  fixed,
  on,
  onChange,
  label,
  disabled = false,
}: {
  first: boolean;
  /** A face, a `#`. */
  mark?: ReactNode;
  title: string;
  line?: string | null;
  /** The word shown in place of the switch when it can't change (“Always”). */
  fixed?: string | null;
  on?: boolean;
  onChange?: (on: boolean) => void;
  /** What a screen reader hears for the switch (“Sam sees # ops”). */
  label: string;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      accessible={!!fixed}
      accessibilityLabel={fixed ? [title, line, fixed].filter(Boolean).join(', ') : undefined}
      style={{
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 6,
        paddingHorizontal: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {mark}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15} weight={600} numberOfLines={1}>
          {title}
        </Text>
        {line ? (
          <Text size={13} lh={1.35} color={theme.colors.mut} numberOfLines={2}>
            {line}
          </Text>
        ) : null}
      </View>
      {fixed ? (
        <Text size={12} mono color={theme.colors.mut}>
          {fixed}
        </Text>
      ) : (
        <Switch
          value={!!on}
          disabled={disabled || !onChange}
          onValueChange={(v) => onChange?.(v)}
          accessibilityLabel={label}
          accessibilityRole="switch"
          {...switchColors(theme, !!on)}
          style={{ minHeight: 44 }}
        />
      )}
    </View>
  );
}

/** A channel's mark in a list of channels: the `#` in mono, as the rooms draw it. */
export function HashMark() {
  const theme = useTheme();
  return (
    <View style={{ width: 28, alignItems: 'center' }}>
      <Text size={16} mono weight={500} color={theme.colors.mut}>
        #
      </Text>
    </View>
  );
}
