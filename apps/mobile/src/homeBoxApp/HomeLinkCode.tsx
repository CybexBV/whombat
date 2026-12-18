/**
 * A Home box that shows a code of eight letters, added to the person's Whombat Link in Whombat Home's own app
 * (docs/decisions/home.md, docs/decisions/product-apps.md): the code is looked up, the screen says what one
 * more box adds and asks for the Subscription Terms when control does, and “Add it” puts the Home box in the account.
 * Then it waits for the Home box's own address and claim link, and the claim takes the six letters on its screen
 * (`HomeLinkClaim.tsx`). Only Home boxes: a Whombat's code is the Whombat app's. It needs the account, so an Android
 * phone signed out is asked to sign in first. The iPhone takes no code at all, signed in or not, as it sells nothing, and
 * neither does an older control: there the screen names Home's own Add a home page on the web, which takes it.
 */
import { HOME_BOX_PATH, homeBoxAppWords } from '@whombat/client/home-box-app';
import {
  addText,
  type ControlApi,
  type LinkAccount,
  type LinkLookup,
  linkAccountErrorText,
  linkAddBoxLine,
  SUBSCRIPTION_TERMS_VERSION,
  whombatLinkText,
} from '@whombat/client/managed';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, View } from 'react-native';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { UI_ORIGINS } from '../managed/config';
import { ErrorLine, Field, Frame, Note } from '../managed/ui';
import { OFFER_LINK } from '../managed/useReach';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import {
  type HomeClaimTarget,
  type HomeLinkAdded,
  homeLinkCodeOf,
  lookupIsHome,
  waitForHomeClaim,
} from './homeLinkAccount';

/**
 * Home's own Add a home page on the hosted app (`app.whombat.com/homebox/add`), where a code goes when this phone can't
 * take it. Only named, never a button: on the iPhone a link there would lead to buying Link, and on Android the Home
 * app opens `/homebox` links itself.
 */
const ADD_PAGE = `${(UI_ORIGINS[0] ?? 'https://app.whombat.com').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')}${HOME_BOX_PATH}/add`;

type Stage =
  | { stage: 'code' }
  | { stage: 'found'; lookup: LinkLookup }
  | { stage: 'waiting' }
  | { stage: 'slow' };

export function HomeLinkCode({
  control,
  offerLink = OFFER_LINK,
  sleep,
  onSignIn,
  onClaim,
  onListed,
  onBack,
}: {
  /** The signed-in account's control; null when this phone isn't signed in. */
  control: Pick<ControlApi, 'linkLookup' | 'linkConfirm' | 'linkAccount'> | null;
  /** Whether the phone may sign the person up for Link (never on the iPhone); a test sets it. */
  offerLink?: boolean;
  /** How it waits between asks for the Home box's address; a test brings its own. */
  sleep?: (ms: number) => Promise<void>;
  onSignIn: () => void;
  /** The Home box is in the account with its claim link: the six letters on its screen next. */
  onClaim: (target: HomeClaimTarget) => void;
  /** The Home box is in the account and set up already: it is under the person's homes now. */
  onListed: () => void;
  onBack: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = mobileTranslator(rawLocale);
  const T = whombatLinkText(rawLocale);
  const add = addText(rawLocale).home;
  const phone = homeBoxAppWords(rawLocale).standalone.phone;
  const [typed, setTyped] = useState('');
  const [stage, setStage] = useState<Stage>({ stage: 'code' });
  const [plan, setPlan] = useState<Pick<LinkAccount, 'plan' | 'offer'> | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const back = { label: homeBoxAppWords(rawLocale).join.cancel, onPress: onBack };
  const lookup = control?.linkLookup?.bind(control);
  const confirm = control?.linkConfirm?.bind(control);
  const load = control?.linkAccount?.bind(control);

  // Android signed out: the account first, then the code goes in here.
  if (!control && offerLink)
    return (
      <Frame title={t('homeLink.title')} sub={t('homeLink.sub')} back={back}>
        <Note text={t('homeLink.signInFirst')} />
        <Button label={t('homeLink.signIn')} size="lg" onPress={onSignIn} />
      </Frame>
    );
  // The iPhone, signed in or not, and an older control: the code goes in on Home's page on the web. Signing in here
  // still matters, as the home then shows under the account's homes.
  if (!control || !offerLink || !lookup || !confirm || !load)
    return (
      <Frame title={t('homeLink.title')} sub={t('homeLink.subElsewhere', { page: ADD_PAGE })} back={back}>
        <Note text={t(control ? 'homeLink.where' : 'homeLink.whereSignIn')} />
        {control ? null : (
          <Button label={t('homeLink.signIn')} variant="secondary" size="lg" onPress={onSignIn} />
        )}
      </Frame>
    );

  const settle = (added: HomeLinkAdded | 'stopped') => {
    if (added === 'stopped' || !live.current) return;
    if (added.kind === 'claim') onClaim(added.target);
    else if (added.kind === 'listed') onListed();
    else setStage({ stage: 'slow' });
  };
  const wait = (device: string) => {
    setStage({ stage: 'waiting' });
    void waitForHomeClaim({
      device,
      load,
      live: () => live.current,
      ...(sleep && { sleep }),
    }).then(settle);
  };

  const find = async () => {
    const got = homeLinkCodeOf(typed);
    if ('problem' in got) {
      setError(T.errors.badCode);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const found = await lookup(got.code);
      if (!live.current) return;
      if (!lookupIsHome(found)) {
        setError(t('homeLink.notHome'));
        return;
      }
      setAgreed(false);
      setStage({ stage: 'found', lookup: found });
      // The plan only adds the price line: without it the code is still added.
      load().then(
        (account) => live.current && setPlan(account),
        () => {},
      );
    } catch (e) {
      if (live.current) setError(linkAccountErrorText(e, rawLocale));
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const confirmIt = async (found: LinkLookup, askTerms: boolean) => {
    setBusy(true);
    setError(null);
    try {
      // The terms this app shows; control refuses another version.
      const box = await confirm(found.code, askTerms ? { version: SUBSCRIPTION_TERMS_VERSION } : undefined);
      if (live.current) wait(box.device);
    } catch (e) {
      if (live.current) setError(linkAccountErrorText(e, rawLocale));
    } finally {
      if (live.current) setBusy(false);
    }
  };

  if (stage.stage === 'waiting' || stage.stage === 'slow')
    return (
      <Frame title={t('homeLink.title')}>
        {stage.stage === 'waiting' ? (
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
            accessibilityLiveRegion="polite"
          >
            <ActivityIndicator color={theme.colors.mut} />
            <Text size={15} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
              {t('homeLink.waiting')}
            </Text>
          </View>
        ) : (
          <>
            <Note text={t('homeLink.slow')} />
            <Button label={t('homeLink.toHomes')} size="lg" onPress={onListed} />
          </>
        )}
      </Frame>
    );

  if (stage.stage === 'found') {
    const found = stage.lookup;
    const askTerms = !found.linked && found.termsVersion !== undefined;
    const extra = found.linked ? null : linkAddBoxLine(found, plan?.plan, plan?.offer, rawLocale);
    return (
      <Frame title={add.confirmTitle} sub={add.showing(found.code)} back={back}>
        {found.trial ? <Note text={phone.trial} /> : null}
        {extra ? (
          <Text size={14} lh={1.45} color={theme.colors.mut} testID="home-link-extra">
            {extra}
          </Text>
        ) : null}
        {askTerms ? <TermsCheck checked={agreed} onChange={setAgreed} /> : null}
        <ErrorLine text={error} />
        <Button
          label={busy ? T.confirming : T.confirm}
          size="lg"
          busy={busy}
          disabled={busy || (askTerms && !agreed)}
          // Already in the account: confirming again is fine, and names its device.
          onPress={() => void confirmIt(found, askTerms)}
        />
        <Button
          label={T.otherCode}
          variant="quiet"
          disabled={busy}
          onPress={() => {
            setError(null);
            setStage({ stage: 'code' });
          }}
        />
      </Frame>
    );
  }

  return (
    <Frame title={t('homeLink.title')} sub={t('homeLink.sub')} back={back}>
      <Field
        label={T.code}
        hint={T.codeHint}
        placeholder="ABCD-EFGH"
        value={typed}
        onChangeText={(v) => {
          setTyped(v);
          setError(null);
        }}
        mono
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        onSubmitEditing={() => void find()}
      />
      <ErrorLine text={error} />
      <Button
        label={busy ? T.finding : T.find}
        size="lg"
        busy={busy}
        disabled={typed.trim().length === 0}
        onPress={() => void find()}
      />
    </Frame>
  );
}

/** “I agree to the Whombat Subscription Terms”: unticked, before “Add it”; the terms open in the browser. */
function TermsCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const T = whombatLinkText(rawLocale);
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        accessibilityLabel={`${T.termsAgree} ${T.termsLink}`}
        onPress={() => onChange(!checked)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            borderWidth: 1.5,
            borderColor: checked ? theme.colors.btn : theme.colors.line2,
            backgroundColor: checked ? theme.colors.btn : theme.colors.sf,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {checked ? (
            <Text size={14} weight={700} color={theme.colors.btnfg}>
              ✓
            </Text>
          ) : null}
        </View>
        <Text size={14} color={theme.colors.ink2}>
          {`${T.termsAgree} `}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="link"
        onPress={() =>
          void Linking.openURL(`${UI_ORIGINS[0] ?? 'https://app.whombat.com'}/legal/subscription-terms`)
        }
        style={{ minHeight: 44, justifyContent: 'center' }}
      >
        <Text size={14} color={theme.colors.ink} style={{ textDecorationLine: 'underline' }}>
          {T.termsLink}
        </Text>
      </Pressable>
    </View>
  );
}
