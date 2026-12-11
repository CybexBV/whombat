/**
 * Your passkey in a box's Settings on the phone (docs/decisions/multi-box.md): it is the person's, not this box's, so
 * one row says what it opens and goes to the Account screen, where it is set up and managed.
 */
import { accountPageWords } from '@whombat/client/managed';
import { useSyncExternalStore } from 'react';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import { KeyRound } from '../ui/icons';
import { LinkRow } from './ui';

export function YourPasskeyAccountRow({ first = false }: { first?: boolean }) {
  const { rawLocale } = useI18n();
  const words = accountPageWords(rawLocale).passkey;
  const navigation = useAppNavigation();
  const own = nativeHomeDevice().own;
  const homes = useSyncExternalStore(own.subscribe, () => own.list().length);
  return (
    <LinkRow
      first={first}
      icon={KeyRound}
      title={words.section}
      body={words.opens({ whombats: 1, homes })}
      label={words.manageLabel}
      onPress={() => navigation.navigate('Account')}
    />
  );
}
