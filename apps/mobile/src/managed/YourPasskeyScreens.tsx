/**
 * The screens of a sign-in with your passkey on the phone, the same in both apps: while it signs in and opens the boxes
 * of its list, and how it went when something didn't open. Each app says which boxes and in which words
 * (`YourPasskeySignIn.tsx` for Whombats, `YourPasskeySignInHome.tsx` for homes).
 */
import { personalPasskeyWords } from '@whombat/client/managed';
import { useState } from 'react';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button, Loading } from '../ui/primitives';
import { Card, Frame, Row } from './ui';
import { type PersonalOutcomeRow, phonePersonalProblem, yourPasskeyText } from './yourPasskey';

/** A line under a row: what the phone asks for now, what went wrong, or what it did. */
export function RowNote({ text }: { text: string | null | undefined }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text size={13} lh={1.4} color={theme.colors.ink2} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

/**
 * While the phone signs in with your passkey and opens the boxes of its list: “Opening your Whombats…”, or the app's own
 * words for that step (`opening`; the Home app's say homes).
 */
export function YourPasskeyProgressScreen({
  step,
  opening,
}: {
  step: 'signing_in' | 'opening';
  opening?: string;
}) {
  const { rawLocale } = useI18n();
  const W = personalPasskeyWords(rawLocale);
  const P = yourPasskeyText(rawLocale);
  return (
    <Frame title={step === 'opening' ? (opening ?? P.opening) : W.signIn.signingIn}>
      <Loading />
    </Frame>
  );
}

/**
 * How a sign-in with your passkey went, per box, when something didn't open: Continue into those that did (or the
 * account), Try again for the rest, or another way in.
 */
export function YourPasskeyResultScreen({
  title,
  text,
  rows,
  onContinue,
  onAgain,
  onOtherWay,
}: {
  title: string;
  text: string | null;
  rows: readonly PersonalOutcomeRow[];
  onContinue: (() => void) | null;
  onAgain: () => Promise<void>;
  onOtherWay: () => void;
}) {
  const { rawLocale } = useI18n();
  const P = yourPasskeyText(rawLocale);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Frame title={title} sub={text}>
      <Card>
        {rows.map((r, i) => (
          <Row
            key={r.appliance}
            first={i === 0}
            dot={r.state === 'open' ? 'ok' : r.state === 'offline' ? 'warn' : 'bad'}
            dotLabel={r.text}
            title={r.name}
            body={r.text}
          />
        ))}
      </Card>
      <RowNote text={problem} />
      {onContinue ? <Button label={P.continue} size="lg" disabled={busy} onPress={onContinue} /> : null}
      <Button
        label={P.again}
        variant={onContinue ? 'secondary' : 'primary'}
        size="lg"
        busy={busy}
        onPress={() => {
          setBusy(true);
          setProblem(null);
          onAgain()
            .catch((e: unknown) => setProblem(phonePersonalProblem(e, rawLocale)))
            .finally(() => setBusy(false));
        }}
      />
      <Button label={P.otherWay} variant="quiet" disabled={busy} onPress={onOtherWay} />
    </Frame>
  );
}
