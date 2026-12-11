/**
 * The pieces Your Whombats and Your homes share on the phone's Manage page: a tone's colour, the 44dp square button,
 * the ⋯ menu (iOS's own on an iPhone, a sheet elsewhere), a box's name typed in its row, what a box just said of its
 * health, and the one Add a box row that opens the choice of a Whombat or a Whombat Home in place.
 */
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { type HealthWord, homeText } from '@whombat/client/managed';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import type { NativeMenuSpec } from '../data/nativeMenu';
import { AddBoxOption } from '../homeBoxApp/AddBoxChoice';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { tint } from '../ui/glanceColors';
import { Ellipsis, Plus } from '../ui/icons';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../ui/nativeMenu';
import { Touchable } from '../ui/Touchable';
import { RowButton } from './ManageWhombatsPasskey';
import { ErrorLine } from './ui';

export type Theme = ReturnType<typeof useTheme>;

export function toneColor(theme: Theme, tone: 'ok' | 'warn' | 'bad' | 'mut'): string {
  return tone === 'ok'
    ? theme.colors.ok
    : tone === 'warn'
      ? theme.colors.warn
      : tone === 'bad'
        ? theme.colors.bad
        : theme.colors.mut;
}

export function squareButton(theme: Theme) {
  return {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
}

/** A ⋯ (44dp): iOS's own menu from the button on iPhone, the same choices in a sheet elsewhere. */
export function MoreButton({
  spec,
  label,
  onPick,
  face,
}: {
  spec: NativeMenuSpec;
  label: string;
  onPick: (id: string) => void;
  face?: ReactNode;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const box = face
    ? ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' } as const)
    : squareButton(theme);
  const look = face ?? <Ellipsis size={17} color={theme.colors.mut} strokeWidth={2} />;
  if (hasNativeMenu)
    return (
      <NativeMenu spec={spec} onPick={onPick} trigger="tap" label={label} style={box}>
        <View style={box}>{look}</View>
      </NativeMenu>
    );
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        style={box}
      >
        {look}
      </Touchable>
      <MenuSheet
        spec={open ? spec : null}
        visible={open}
        label={label}
        onClose={() => setOpen(false)}
        onPick={onPick}
      />
    </>
  );
}

/** What a box just said of itself (backups, an update, devices that need a look), each with the dot of its tone. */
export function HealthLine({ words }: { words: readonly HealthWord[] }) {
  const theme = useTheme();
  if (words.length === 0) return null;
  return (
    <View
      testID="box-health"
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 2 }}
    >
      {words.map((w) => (
        <View key={w.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: toneColor(theme, w.tone) }} />
          <Text size={13} color={w.tone === 'bad' ? theme.colors.bad : theme.colors.mut}>
            {w.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A box's name typed in its row, beside its mark: Save takes it to the box, Cancel leaves it as it was. */
export function NameEdit({
  mark,
  name,
  onSave,
  onClose,
}: {
  mark: ReactNode;
  name: string;
  onSave: (typed: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale).rename;
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const metrics = textMetrics({ size: 15, family: 'sans' });
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const failed = await onSave(typed);
    setBusy(false);
    if (failed) setProblem(failed);
    else onClose();
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
      {mark}
      <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
        <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
          {w.label.toUpperCase()}
        </Text>
        {/* The field's focus ring: a wash of the brand colour around its border. */}
        <View
          style={{
            padding: 3,
            margin: -3,
            borderRadius: 15,
            backgroundColor: tint(theme.colors.brand, 0.22),
          }}
        >
          <TextInput
            value={typed}
            onChangeText={(v) => {
              setTyped(v);
              setProblem(null);
            }}
            accessibilityLabel={w.labelFor(name)}
            placeholder={w.placeholder}
            placeholderTextColor={theme.colors.placeholder}
            selectionColor={theme.colors.brand}
            autoFocus
            selectTextOnFocus
            autoCapitalize="words"
            returnKeyType="done"
            editable={!busy}
            onSubmitEditing={() => void save()}
            style={{
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.brand,
              backgroundColor: theme.colors.bg,
              color: theme.colors.ink,
              fontFamily: metrics.fontFamily,
              fontSize: metrics.fontSize,
              includeFontPadding: false,
            }}
          />
        </View>
        <ErrorLine text={problem} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <RowButton label={busy ? w.saving : w.save} primary busy={busy} onPress={() => void save()} />
          <RowButton label={w.cancel} quiet onPress={onClose} />
        </View>
      </View>
    </View>
  );
}

/**
 * Add a box, on a dashed row: a tap opens the choice in place, a Whombat or a Whombat Home. Where the phone can't add
 * a home here, the row adds a Whombat at once. `quiet` for a person with only homes: one calm row at the end.
 */
export function AddBoxRow({
  onWhombat,
  onHome,
  open: openAtFirst = false,
  hint,
}: {
  onWhombat: () => void;
  onHome: (() => void) | null;
  /** The choice shows from the start (nothing to list yet: adding a box is the page). */
  open?: boolean;
  hint: string;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const words = homeBoxAppWords(rawLocale).addBox;
  const [choosing, setChoosing] = useState(openAtFirst);
  const choose = onHome !== null;
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: theme.colors.line2,
        overflow: 'hidden',
      }}
    >
      <Touchable
        onPress={choose ? () => setChoosing((v) => !v) : onWhombat}
        feedback="wash"
        accessibilityRole="button"
        accessibilityLabel={w.add}
        accessibilityHint={hint}
        {...(choose && { accessibilityState: { expanded: choosing } })}
        testID="manage-add"
        style={{
          minHeight: 70,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          paddingVertical: 13,
          paddingHorizontal: 18,
        }}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Plus size={18} color={theme.colors.ink2} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={15} weight={500}>
            {w.add}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {hint}
          </Text>
        </View>
      </Touchable>
      {choose && choosing ? (
        <View accessibilityLabel={words.lead}>
          <AddBoxOption title={words.whombat} line={words.whombatLine} onPress={onWhombat} inset={18} />
          <AddBoxOption home title={words.home} line={words.homeLine} onPress={onHome} inset={18} />
        </View>
      ) : null}
    </View>
  );
}
