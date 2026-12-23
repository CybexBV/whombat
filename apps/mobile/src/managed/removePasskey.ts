/**
 * Removing one of the person's passkeys from a Whombat on the phone (Whombat docs/decisions/passkeys.md PK-15), the same
 * in every list: a touch first where that spares them the wait before the next one, and without a touch a question that
 * says what it costs.
 */
import { passkeyCopy, removeWithTouch } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { Alert } from 'react-native';
import { mobileTranslator } from '../i18n';
import { PASSKEYS } from './passkeyEnv';

export function removePasskeyHere(input: {
  session: ApplianceSession;
  /** The Whombat's PeerId as this phone pinned it. */
  appliance: string;
  /** This phone's key's PeerId. */
  endpoint: string | null;
  id: string;
  /** What to do while the phone asks for the touch. */
  onPrompt: (text: string) => void;
  locale: string | null;
  account?: Parameters<typeof removeWithTouch>[0]['account'];
}): ReturnType<typeof removeWithTouch> {
  const t = passkeyCopy(input.locale);
  const cancel = mobileTranslator(input.locale).t('managed2.cancel');
  return removeWithTouch({
    ...input,
    platform: PASSKEYS,
    onPrompt: () => input.onPrompt(t.touchFirst),
    withoutTouch: () =>
      new Promise((resolve) =>
        Alert.alert(
          t.remove,
          t.removeWithout,
          [
            { text: cancel, style: 'cancel', onPress: () => resolve(false) },
            { text: t.remove, style: 'destructive', onPress: () => resolve(true) },
          ],
          { onDismiss: () => resolve(false) },
        ),
      ),
  });
}
