/**
 * Your passkey on a Home box, on the phone (docs/decisions/home.md, “Your passkey on a Home box”): the passkey that
 * opens the person's Whombats opens their Home boxes too, and each Home box checks it itself.
 *
 * - “Sign in with your passkey” where a Home box doesn't know this phone yet: one touch over the Home box's own
 *   challenge, which works on the home network without the internet.
 * - “Use your passkey here” after claiming or joining a Home box: their passkey first, “Make my passkey” when they have
 *   none; “Not now” skips it.
 *
 * The steps are the shared client's (`useHomePasskeySignIn`, `useHomePasskeySetup`); this draws them.
 */
import { fillWords, HOME_PASSKEY_RP_ORDER, homeBoxAppWords } from '@whombat/client/home-box-app';
import { useHomePasskeySetup, useHomePasskeySignIn } from '@whombat/client/home-box-app/react';
import { personalPasskeyWords } from '@whombat/client/managed';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useRef } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import type { HomeDevice } from './device';
import type { HomeBoxHere } from './here';

/** A line under the buttons: what went wrong, said to a screen reader too. */
function ProblemLine({ text }: { text: string | null }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text size={14} lh={1.45} color={theme.colors.bad} accessibilityLiveRegion="assertive">
      {text}
    </Text>
  );
}

/**
 * “Sign in with your passkey” on a Home box that doesn't know this phone yet, under what the page says about it: the
 * button and the line that it works at home without the internet. Nothing where this phone has no passkeys.
 */
export function HomePasskeySignInPart({
  here,
  device,
}: {
  here: Pick<HomeBoxHere, 'connection' | 'name'>;
  device: HomeDevice | null;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).passkey;
  const platform = device?.passkeys?.platform ?? null;
  const signIn = useHomePasskeySignIn({
    connection: here.connection,
    platform,
    home: here.name,
    rpIds: HOME_PASSKEY_RP_ORDER,
    locale: rawLocale,
  });
  if (!platform) return null;
  return (
    <View testID="homebox-passkey-sign-in" style={{ gap: 10 }} accessibilityLiveRegion="polite">
      <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
        {fillWords(w.signInLine, { home: here.name })}
      </Text>
      <ProblemLine text={signIn.problem} />
      <Button
        label={signIn.busy ? w.signingIn : w.signIn}
        size="lg"
        busy={signIn.busy}
        onPress={() => void signIn.run()}
      />
    </View>
  );
}

/**
 * “Use your passkey here”, offered once after claiming or joining a Home box, in the Home box's own session: one touch
 * links the person's passkey (the list it ends with is kept on this phone); when they have none, “Make my passkey”.
 * `onAnswered` with what it said once done, or null on “Not now”.
 */
export function HomePasskeyOffer({
  here,
  device,
  onAnswered,
}: {
  here: Pick<HomeBoxHere, 'box' | 'connection' | 'name' | 'state'>;
  device: HomeDevice;
  onAnswered: (said: string | null) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).passkey;
  const pSetup = personalPasskeyWords(rawLocale).setup;
  const answered = useRef(onAnswered);
  answered.current = onAnswered;
  const setup = useHomePasskeySetup({
    connection: here.connection,
    platform: device.passkeys?.platform ?? null,
    box: here.box,
    home: here.name,
    name: device.phoneName(rawLocale),
    list: device.passkeys?.list ?? null,
    rpId: HOSTED_APP_RP_ID,
    locale: rawLocale,
    onDone: (way) => answered.current(fillWords(way === 'made' ? w.made : w.linked, { home: here.name })),
  });
  const make = setup.way === 'make';
  const open = here.state.phase === 'open';
  return (
    <View
      testID="homebox-passkey-offer"
      style={{ padding: 16, gap: 10, borderRadius: theme.radii.panel, backgroundColor: theme.colors.sf }}
      accessibilityLiveRegion="polite"
    >
      <Text size={15.5} weight={600} accessibilityRole="header">
        {w.offerTitle}
      </Text>
      <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
        {make ? w.offerMakeLine : fillWords(w.offerLine, { home: here.name })}
      </Text>
      {setup.prompt ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {setup.prompt}
        </Text>
      ) : null}
      <ProblemLine text={setup.problem} />
      <Button
        label={make ? w.make : w.use}
        size="lg"
        busy={setup.busy}
        disabled={!open}
        onPress={() => void setup.run()}
      />
      <Button
        label={make ? pSetup.again : pSetup.makeInstead}
        variant="quiet"
        disabled={setup.busy}
        onPress={make ? setup.again : setup.makeNew}
      />
      <Button label={w.later} variant="quiet" disabled={setup.busy} onPress={() => answered.current(null)} />
    </View>
  );
}
