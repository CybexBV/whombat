/**
 * A device's address as people have it: typed, pasted with a space in it, or the whole link from their browser's bar
 * (`homeAddressFrom`). It says in words why something can't be an address, and only an address comes out.
 */
import {
  connectorPageWords,
  type HomeAddressProblem,
  homeAddressFrom,
  homeAddressProblemText,
} from '@whombat/client/home-box-app';
import { type ReactNode, type Ref, useState } from 'react';
import { Platform, type TextInput as RNTextInput, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { useTextRoom } from '../ui/textRoom';
import { IN_CARD } from './connectorLook';

/** What the field holds, and `read`, which gives the address or shows what is wrong with it. */
export function useAddressInput(initial = '') {
  const { rawLocale } = useI18n();
  const [text, set] = useState(initial);
  const [problem, setProblem] = useState<HomeAddressProblem | null>(null);
  return {
    text,
    problem: problem && homeAddressProblemText(problem, rawLocale),
    setText(next: string) {
      setProblem(null);
      set(next);
    },
    read(): string | null {
      const got = homeAddressFrom(text);
      if ('problem' in got) {
        setProblem(got.problem);
        return null;
      }
      set(got.address);
      return got.address;
    },
  };
}
export type AddressInputHook = ReturnType<typeof useAddressInput>;

export function AddressInput({
  field,
  label,
  error,
  hint,
  onGo,
  inputRef,
  disabled = false,
  button,
}: {
  field: AddressInputHook;
  /** “Its address on your home network” when left out. */
  label?: string;
  /** What the box said about the last one. */
  error?: string | null;
  hint?: string | null;
  /** The keyboard's own Go. */
  onGo: () => void;
  inputRef?: Ref<RNTextInput>;
  disabled?: boolean;
  /** Its button, beside the field while an address has room there, else under it. */
  button?: { label: string; draw: ReactNode };
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const name = label ?? connectorPageWords(rawLocale).address.labelPlain;
  const metrics = textMetrics({ size: 16, family: 'sans', lineHeight: 1.3 });
  const wrong = field.problem ?? error;
  const room = useTextRoom();
  // The longest address, in the field's own sides (26), next to its button.
  const beside =
    !!button &&
    room.beside({
      inset: IN_CARD + 26,
      lead: 0,
      end: room.button(button.label, 15, 38),
      gap: 8,
      words: [{ text: '192.168.100.200', size: 16 }],
    });
  return (
    <View style={{ gap: 6 }}>
      <Text size={14} weight={600} lh={1.35}>
        {name}
      </Text>
      <View style={{ flexDirection: beside ? 'row' : 'column', gap: 8 }}>
        <TextInput
          ref={inputRef}
          value={field.text}
          onChangeText={field.setText}
          editable={!disabled}
          onSubmitEditing={onGo}
          submitBehavior="submit"
          returnKeyType="go"
          enterKeyHint="go"
          accessibilityLabel={name}
          accessibilityHint={wrong ?? hint ?? undefined}
          // iOS has a keyboard with the numbers in front that still takes a pasted link. Android's number pad takes
          // digits alone, pasted ones too, so there it is the one for addresses.
          keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'url'}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          spellCheck={false}
          placeholder="192.168.1.20"
          placeholderTextColor={theme.colors.placeholder}
          selectionColor={theme.colors.brand}
          cursorColor={theme.colors.ink}
          style={{
            ...(beside && { flex: 1, minWidth: 0 }),
            minHeight: 46,
            paddingVertical: 10,
            paddingHorizontal: 12,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: wrong ? theme.colors.bad : theme.colors.line2,
            backgroundColor: theme.colors.bg,
            color: theme.colors.ink,
            fontFamily: metrics.fontFamily,
            fontSize: metrics.fontSize,
            includeFontPadding: false,
          }}
        />
        {button?.draw ?? null}
      </View>
      {wrong ? (
        <Text size={13.5} lh={1.4} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {wrong}
        </Text>
      ) : null}
      {hint ? (
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
