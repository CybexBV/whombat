/**
 * Signing an online account in from Settings on the phone (Home API 2.42, `online.signIn`), open under the account's
 * row: ask the Home box for a short code, then the provider's page and the code, checked only when the owner presses
 * Check now.
 *
 * The page is the one the contract allows for the provider, shown as words, with a button that opens it only when
 * pressed. The code is spoken letter by letter to a screen reader, never copied or kept, and goes when the sign-in ends,
 * is cancelled, runs out or the session changes. Cancel sign-in, or closing the form while a code shows, cancels it.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeOnlineSignInWords,
  homeOnlineSignInCheckIn,
  homeOnlineSignInHost,
  homeOnlineSignInLeft,
  homeOnlineSignInSaidText,
  homeOnlineSignInSpelled,
  homeOnlineSignInText,
  homeOnlineWords,
} from '@whombat/client/home-box-app';
import type { HomeOnlineSignInFor, useHomeOnlineSignIn } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { Linking, View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CircleAlert, CircleCheck, ExternalLink, KeyRound, ShieldCheck } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Note } from './onlineParts';

export type HomeOnlineSignInFlow = ReturnType<typeof useHomeOnlineSignIn>;

export function OnlineSignInForm({
  account,
  flow,
  w,
  o,
  reading,
  onClose,
}: {
  account: HomeOnlineSignInFor;
  flow: HomeOnlineSignInFlow;
  w: HomeOnlineSignInWords;
  o: HomeViewOptions;
  /** The accounts are being read: a start waits, so it names the revision as it is now. */
  reading: boolean;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { state, now } = flow;
  const text = homeOnlineSignInText(account, o);
  const provider = homeOnlineWords(o.locale).providers[account.provider];
  const mine = state.for?.account === account.account;
  const code = mine && state.step === 'code' ? state.code : null;
  const said = mine && (state.step === 'ready' || state.step === 'code') ? state.said : null;
  const shown = said ? homeOnlineSignInSaidText(said, account, now, o) : null;
  const starting = mine && state.step === 'starting';
  const checking = code !== null && state.step === 'code' && state.checking;
  const cancelling = mine && state.step === 'cancelling';
  const checkIn = code ? homeOnlineSignInCheckIn(code, now) : 0;
  const close = () => {
    if (starting) return;
    if (code) void flow.cancel();
    onClose();
  };
  const line = (words: string, testID?: string) => (
    <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID={testID}>
      {words}
    </Text>
  );
  const hint = (words: string, testID?: string) => (
    <Text size={12.5} lh={1.4} color={theme.colors.mut} testID={testID}>
      {words}
    </Text>
  );
  const saidNote = shown ? (
    <View
      accessibilityRole={shown.alert ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      testID={`online-sign-in-${said?.kind ?? ''}`}
    >
      <Note icon={shown.alert ? CircleAlert : CircleCheck} tone={shown.alert ? 'warn' : undefined}>
        {shown.text}
      </Note>
    </View>
  ) : null;
  return (
    <View style={{ gap: 10, marginTop: 4 }} testID="online-sign-in">
      <Text size={15} weight={700} accessibilityRole="header">
        {text.title}
      </Text>
      {code ? (
        <View style={{ gap: 14 }} testID="online-sign-in-code">
          <Step n={1} title={w.code.page}>
            <Text size={13} lh={1.45} mono color={theme.colors.ink2} selectable testID="online-sign-in-page">
              {code.verification}
            </Text>
            <Button
              label={fillWords(w.act.open, { host: homeOnlineSignInHost(code.verification) })}
              icon={ExternalLink}
              variant="secondary"
              wrap
              onPress={() => void Linking.openURL(code.verification).catch(() => {})}
            />
            {hint(fillWords(w.code.openHint, { provider }))}
          </Step>
          <Step n={2} title={w.code.enter}>
            {/* Big and spaced for the eye; a screen reader hears it letter by letter. */}
            <View
              style={{
                alignSelf: 'flex-start',
                maxWidth: '100%',
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Text
                size={26}
                weight={500}
                mono
                tracking={2}
                accessibilityLabel={homeOnlineSignInSpelled(code.userCode, o)}
                testID="online-sign-in-user-code"
              >
                {code.userCode}
              </Text>
            </View>
            {hint(fillWords(w.code.expiresIn, { left: homeOnlineSignInLeft(code.expires, now) }))}
          </Step>
          <Step n={3} title={fillWords(w.code.afterYes, { provider })}>
            {checkIn > 0
              ? hint(w.code.checkIn(checkIn, { count: checkIn }), `online-sign-in-check-in-${checkIn}`)
              : null}
          </Step>
          {saidNote}
          {hint(fillWords(w.code.trust, { provider }))}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
            <Button
              label={checking ? w.act.sending : w.act.check}
              busy={checking}
              disabled={!flow.mayCheck}
              wrap
              onPress={() => void flow.check()}
            />
            <Button label={w.act.cancel} variant="secondary" disabled={cancelling} wrap onPress={close} />
          </View>
        </View>
      ) : (
        <View style={{ gap: 8 }} testID="online-sign-in-start">
          {line(text.intro)}
          {hint(text.asks)}
          {hint(w.sheet.readOnly)}
          {hint(w.sheet.home)}
          {starting || cancelling ? (
            <View accessibilityLiveRegion="polite">
              <Note icon={KeyRound}>
                {fillWords(starting ? w.status.starting : w.status.cancelling, { provider })}
              </Note>
            </View>
          ) : (
            (saidNote ?? (
              <Note icon={ShieldCheck} testID="online-sign-in-trust">
                {fillWords(w.code.trust, { provider })}
              </Note>
            ))
          )}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
            <Button
              label={said ? w.act.startAgain : w.act.start}
              icon={KeyRound}
              busy={starting}
              disabled={!flow.mayStart || reading || cancelling}
              wrap
              onPress={() => void flow.start(account)}
            />
            <Button label={w.act.close} variant="secondary" disabled={starting} wrap onPress={close} />
          </View>
        </View>
      )}
    </View>
  );
}

/** One numbered step: its number is decorative, as the order on screen says it. */
function Step({ n, title, children }: { n: number; title: string; children?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 10 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 24,
          height: 24,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text size={12.5} weight={600} color={theme.colors.ink2}>
          {String(n)}
        </Text>
      </View>
      <View style={{ flex: 1, gap: 6, minWidth: 0 }}>
        <Text size={14} weight={600} lh={1.4}>
          {title}
        </Text>
        {children}
      </View>
    </View>
  );
}
