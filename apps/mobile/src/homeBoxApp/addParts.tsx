/**
 * Parts Add a Whombat Home's forms share (`AddPage.tsx`, `OwnerRecoveryPart.tsx`): the six letters on the Home box's
 * screen as six boxes, and the plain words in the brand colour that switch between the ways in.
 */
import { PAIR_LETTERS_LENGTH } from '@whombat/client/home-box';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { Touchable } from '../ui/Touchable';

/**
 * The six letters on the Home box's screen as six boxes, three and three: one field under them takes the typing (and
 * a paste), the boxes show it, the next box to fill marked while it has the focus.
 */
export function LetterBoxes({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInput>(null);
  const chars = [...value];
  return (
    <View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
      >
        {Array.from({ length: PAIR_LETTERS_LENGTH }, (_, i) => {
          const current = focused && i === Math.min(chars.length, PAIR_LETTERS_LENGTH - 1);
          return (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the boxes are the six places, in order
              key={i}
              style={{
                width: 48,
                height: 58,
                marginLeft: i === PAIR_LETTERS_LENGTH / 2 ? 10 : 0,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: current ? 2 : 1,
                borderColor: current ? theme.colors.ink : theme.colors.line2,
                borderRadius: theme.radii.buttonLarge,
                backgroundColor: theme.colors.bg,
              }}
            >
              <Text size={26} weight={500} mono maxFontSizeMultiplier={1.2}>
                {chars[i] ?? ''}
              </Text>
            </View>
          );
        })}
      </View>
      <TextInput
        ref={input}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={label}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        caretHidden
        maxLength={PAIR_LETTERS_LENGTH + 2}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          color: 'transparent',
          backgroundColor: 'transparent',
          fontSize: 1,
        }}
      />
    </View>
  );
}

/** “I have an invite link”: words in the brand colour, centred, 44 high. */
export function TextButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      feedback="fade"
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        alignSelf: 'center',
        minHeight: 44,
        justifyContent: 'center',
        paddingHorizontal: 8,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text size={14.5} weight={600} color={theme.colors.brand}>
        {label}
      </Text>
    </Touchable>
  );
}
