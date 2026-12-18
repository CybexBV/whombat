/**
 * Deleting the person's Whombat account (docs/app/decisions/app-managed.md, “Deleting the cloud account”): the screen
 * the Whombat app opens from Your Whombats, and the Account screen where the app offers it there (Whombat Home). Apart
 * from the other managed journeys, so the Account screen loads only this one.
 */
import { useState } from 'react';
import { useI18n } from '../i18n';
import { Button } from '../ui/primitives';
import { confirmsEmail, type DeleteAccountWords } from './accountDeletion';
import { managedCopy } from './copy';
import { Card, ErrorLine, Field, Frame, Row } from './ui';

/**
 * What deleting the account deletes and what stays, then the account's email typed to confirm: only then does “Delete
 * my account” send it, once. Whombat's words on Your Whombats; the Account screen passes the app's own (`words`,
 * `backLabel`: Whombat Home's say the homes stay and the account goes from both apps).
 */
export function DeleteAccountScreen({
  email,
  onDelete,
  onBack,
  words,
  backLabel,
}: {
  email: string;
  /** Deletes the account; answers the words of a refusal, or null once it's gone. */
  onDelete: (typed: string) => Promise<string | null>;
  onBack: () => void;
  /** The screen's words in the app it shows in (`deleteAccountWords`); Whombat's on Your Whombats without them. */
  words?: DeleteAccountWords;
  /** The page Back goes to; Your Whombats without it. */
  backLabel?: string;
}) {
  const { rawLocale } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);

  const t = words ?? managedCopyHere.account;
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = confirmsEmail(typed, email);
  const submit = async () => {
    // A second press while the first is on its way sends nothing more.
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    const refused = await onDelete(typed.trim());
    if (refused) {
      setError(refused);
      setBusy(false);
    }
  };
  return (
    <Frame
      kicker={t.kicker}
      title={t.title}
      sub={t.sub}
      tip={t.tip}
      back={{ label: backLabel ?? managedCopyHere.appliances.title, onPress: onBack }}
    >
      <Card label={t.deleted}>
        {t.deletedItems.map((item, i) => (
          <Row key={item} first={i === 0} title={item} />
        ))}
      </Card>
      <Card label={t.kept}>
        {t.keptItems.map((item, i) => (
          <Row key={item} first={i === 0} title={item} />
        ))}
      </Card>
      <Field
        label={t.email}
        hint={email}
        value={typed}
        onChangeText={setTyped}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
      />
      <ErrorLine text={error} />
      <Button
        label={busy ? t.deleting : t.go}
        size="lg"
        busy={busy}
        disabled={!matches}
        onPress={() => void submit()}
      />
    </Frame>
  );
}
