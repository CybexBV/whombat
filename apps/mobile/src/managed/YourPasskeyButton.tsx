import { passkeyCopy, personalPasskeyWords } from '@whombat/client/managed';
import { useState } from 'react';
import { useI18n } from '../i18n';
import { Button } from '../ui/primitives';
import { phonePersonalProblem } from './yourPasskey';

/**
 * “Sign in with your passkey”: one touch opens this app's boxes. What failed is said in `onError`'s line;
 * a dismissed prompt says nothing.
 */
export function YourPasskeyButton({
  onPress,
  onError,
  variant = 'secondary',
}: {
  onPress: () => Promise<void>;
  onError: (text: string | null) => void;
  variant?: 'primary' | 'secondary';
}) {
  const { rawLocale } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      label={personalPasskeyWords(rawLocale).signIn.use}
      variant={variant}
      size="lg"
      wrap
      busy={busy}
      accessibilityHint={passkeyCopy(rawLocale).signInHint}
      onPress={() => {
        setBusy(true);
        onError(null);
        onPress()
          .catch((e: unknown) => onError(phonePersonalProblem(e, rawLocale)))
          .finally(() => setBusy(false));
      }}
    />
  );
}
