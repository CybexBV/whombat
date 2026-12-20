import {
  DEFAULT_WHOMBAT_IDENTITY,
  unifiedWords,
  WHOMBAT_ICONS,
  type WhombatIdentityChoice,
  whombatIdentity,
  whombatIdentityWords,
} from '@whombat/client/unified';
import { BURROW_ACCENTS, type BurrowAccent } from '@whombat/core';
import { type ReactElement, type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { WhombatMark, whombatAccentColor } from '../ui/WhombatMark';
import { whombatIdentities } from '../ui/whombatIdentity';

interface IdentityTarget {
  peerId: string;
  name: string;
  displayName?: string;
  accent: BurrowAccent;
}

/** The same editor in Settings and Manage, even if a Whombat can't be reached. */
export function WhombatIdentityEditor({ box, onClose }: { box: IdentityTarget | null; onClose: () => void }) {
  const { rawLocale } = useI18n();
  const words = whombatIdentityWords(rawLocale);
  return (
    <Sheet visible={!!box} onClose={onClose} title={words.title} label={words.title} surface="sf">
      {box ? <Editor key={box.peerId} box={box} onClose={onClose} /> : null}
    </Sheet>
  );
}

function Editor({ box, onClose }: { box: IdentityTarget; onClose: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = whombatIdentityWords(rawLocale);
  const colours = unifiedWords(rawLocale).accents;
  const [draft, setDraft] = useState<WhombatIdentityChoice>(() => whombatIdentities.get(box.peerId));
  const [failed, setFailed] = useState(false);
  const selected = whombatIdentity(box.name, box.accent, draft);
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12, gap: 18 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <WhombatMark name={box.name} choice={draft} accent={box.accent} size={44} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={17} weight={600}>
            {box.displayName ?? box.name}
          </Text>
          <Text size={14} color={theme.colors.mut} lh={1.4}>
            {words.here}
          </Text>
        </View>
      </View>
      <Choices label={words.icon} value={words.icons[selected.icon]}>
        {WHOMBAT_ICONS.map((icon) => (
          <Option
            key={icon}
            selected={selected.icon === icon}
            label={words.icons[icon]}
            onPress={() => setDraft({ ...draft, icon })}
          >
            <WhombatMark name={box.name} choice={{ ...draft, icon }} accent={box.accent} size={30} />
          </Option>
        ))}
      </Choices>
      <Choices label={words.colour} value={colours[selected.accent]}>
        {BURROW_ACCENTS.map((accent) => (
          <Option
            key={accent}
            selected={selected.accent === accent}
            label={colours[accent]}
            onPress={() => setDraft({ ...draft, accent })}
          >
            <View
              style={{
                width: 26,
                height: 26,
                borderRadius: theme.radii.pill,
                backgroundColor: whombatAccentColor(accent, theme),
              }}
            />
          </Option>
        ))}
      </Choices>
      {failed ? (
        <Text size={14} color={theme.colors.bad} accessibilityRole="alert">
          {words.failed}
        </Text>
      ) : null}
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button style={{ flex: 1 }} wrap label={words.cancel} variant="secondary" onPress={onClose} />
          <Button
            style={{ flex: 1 }}
            wrap
            label={words.save}
            onPress={() => {
              if (whombatIdentities.set(box.peerId, draft)) onClose();
              else setFailed(true);
            }}
          />
        </View>
        <Button
          wrap
          variant="quiet"
          label={words.reset}
          disabled={draft.icon === 'letter' && draft.accent === null}
          onPress={() => setDraft(DEFAULT_WHOMBAT_IDENTITY)}
        />
      </View>
    </ScrollView>
  );
}

function Choices({ label, value, children }: { label: string; value: string; children: ReactElement[] }) {
  const { colors } = useTheme();
  const [columns, setColumns] = useState(6);
  return (
    <View
      style={{ gap: 8 }}
      onLayout={({ nativeEvent }) => setColumns(nativeEvent.layout.width < 6 * 44 + 5 * 6 ? 3 : 6)}
    >
      <Text size={14} weight={600} accessibilityRole="header">
        {label}{' '}
        <Text size={14} color={colors.mut}>
          · {value}
        </Text>
      </Text>
      {children.map((option, start) =>
        start % columns === 0 ? (
          <View key={option.key} style={{ flexDirection: 'row', gap: 6 }}>
            {children.slice(start, start + columns)}
          </View>
        ) : null,
      )}
    </View>
  );
}

function Option({
  label,
  selected,
  onPress,
  children,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      feedback="wash"
      ringRadius={theme.radii.buttonLarge}
      style={{
        minWidth: 44,
        flex: 1,
        height: 48,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: theme.radii.buttonLarge,
        borderWidth: 2,
        borderColor: selected ? theme.colors.ink : 'transparent',
      }}
    >
      {children}
    </Touchable>
  );
}
