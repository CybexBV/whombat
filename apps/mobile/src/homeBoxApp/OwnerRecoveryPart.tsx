/**
 * Get your home back, in Add a Whombat Home on the phone: the owner types the six letters on the Home box's screen and
 * the recovery code they wrote down, and this phone becomes one of their ways in, as the same owner. Only for a Home box
 * on the home network that has an owner; never a join, and nothing else is tried when it doesn't work.
 *
 * The letters and the recovery code live in this form's state only: leaving it, or getting the home back, forgets them.
 * The code is typed hidden, with no autofill or suggestions, so the phone keeps no copy.
 */
import {
  homeLettersInput,
  homeLettersReady,
  homeRecoveryInput,
  homeRecoveryReady,
} from '@whombat/client/home-box';
import { fillWords, homeBoxAppWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { Button } from '../ui/primitives';
import { LetterBoxes, TextButton } from './addParts';
import { type OwnerRecoveryOutcome, ownerRecoveryForgets, ownerRecoveryProblemText } from './ownerRecovery';
import { FieldLabel, NoteBox } from './parts';

export function OwnerRecoveryForm({
  target,
  busy,
  demo = false,
  pageError = null,
  recover,
  onBack,
}: {
  /** The chosen Home box: `ready` to try, `no_owner` (nothing to get back) or `none` chosen yet. */
  target: 'none' | 'no_owner' | 'ready';
  /** Getting it back is under way. */
  busy: boolean;
  /** The demo world, which says which letters its made-up Home box shows. */
  demo?: boolean;
  /** What the page itself has to say (looking on the Wi-Fi went wrong). */
  pageError?: string | null;
  /** Tries it; null when the page went away meanwhile, or the home is back and the page moved on. */
  recover: (input: { letters: string; recoveryCode: string }) => Promise<OwnerRecoveryOutcome | null>;
  /** Back to adding a home the usual way. */
  onBack: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const w = homeBoxAppWords(rawLocale).join;
  const [letters, setLetters] = useState('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const readyLetters = homeLettersReady(letters);
  const readyCode = homeRecoveryReady(code);

  const submit = async () => {
    if (!readyLetters || !readyCode || target !== 'ready' || busy) return;
    setProblem(null);
    const outcome = await recover({ letters: readyLetters, recoveryCode: readyCode });
    if (!outcome || outcome.ok) return;
    const forget = ownerRecoveryForgets(outcome.error);
    if (forget.letters) setLetters('');
    if (forget.code) setCode('');
    setProblem(ownerRecoveryProblemText(outcome.error, rawLocale));
  };

  return (
    <>
      <NoteBox>{t('homeRecover.lead')}</NoteBox>
      <View style={{ gap: 8 }}>
        <FieldLabel>{w.letters}</FieldLabel>
        <LetterBoxes label={w.letters} value={letters} onChange={(v) => setLetters(homeLettersInput(v))} />
        {demo ? (
          <Text size={13} color={theme.colors.mut}>
            {fillWords(w.demoLetters, { letters: FAKE_HOME_LETTERS })}
          </Text>
        ) : null}
      </View>
      <View style={{ gap: 6, marginTop: -8 }}>
        <FieldLabel>{t('homeRecover.code')}</FieldLabel>
        <TextInput
          testID="homebox-recovery-code"
          value={code}
          onChangeText={(v) => setCode(homeRecoveryInput(v))}
          editable={!busy}
          // A secret: typed hidden, no suggestions, no autofill, no keyboard learning, nothing for the phone to keep.
          secureTextEntry
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          textContentType="none"
          spellCheck={false}
          accessibilityLabel={t('homeRecover.code')}
          accessibilityHint={t('homeRecover.codeHint')}
          placeholderTextColor={theme.colors.placeholder}
          selectionColor={theme.colors.brand}
          onSubmitEditing={() => void submit()}
          style={{
            height: 48,
            paddingHorizontal: 12,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            borderRadius: theme.radii.button,
            backgroundColor: theme.colors.bg,
            color: theme.colors.ink,
            fontFamily: codeFont.fontFamily,
            fontSize: codeFont.fontSize,
            includeFontPadding: false,
          }}
        />
        <Text size={13} color={theme.colors.mut}>
          {t('homeRecover.codeHint')}
        </Text>
      </View>
      <View style={{ gap: 18, marginTop: -4 }}>
        {target === 'no_owner' ? (
          <Text size={14.5} lh={1.45} color={theme.colors.ink2} accessibilityLiveRegion="polite">
            {t('homeRecover.noOwner')}
          </Text>
        ) : null}
        <ErrorLine text={problem ?? pageError} />
        <View style={{ gap: 6 }}>
          <Button
            label={busy ? t('homeRecover.busy') : t('homeRecover.submit')}
            size="lg"
            busy={busy}
            disabled={target !== 'ready' || !readyLetters || !readyCode}
            onPress={() => void submit()}
          />
          <TextButton label={w.title} disabled={busy} onPress={onBack} />
        </View>
      </View>
    </>
  );
}

const codeFont = textMetrics({ size: 15, family: 'mono' });
