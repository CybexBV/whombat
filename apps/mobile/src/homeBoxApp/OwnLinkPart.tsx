/**
 * The owner's switch for the Home box's own Link, in its Settings on the phone (docs/decisions/home.md): on, the Home
 * box connects to Whombat's relay itself and gets its own address, where the person's apps and their Whombats elsewhere
 * reach it. The phone keeps what the Home box says of it, so it opens the next session straight there when it isn't
 * home and no Whombat carries one. While the Link waits to be added to the owner's Whombat account, the code for that
 * shows here, with “Add to my account” where the phone may sign up for Link (elsewhere, where to enter it); a Home box no
 * Whombat carries gets its updates only through its own Link, so the part says so while it's off. Right after a claim
 * the owner is offered the same Link once, with the same code after it (`OwnLinkOffer`).
 */
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeOwnLinkView,
  type OwnLinkRead,
  ownHomeBoxWithLink,
} from '@whombat/client/home-box-app';
import { useHomeOwnLink, useHomeOwnLinkSet } from '@whombat/client/home-box-app/react';
import {
  type LinkAccount,
  type LinkLookup,
  linkAccountErrorText,
  linkAddBoxLine,
  SUBSCRIPTION_TERMS_VERSION,
  whombatLinkText,
} from '@whombat/client/managed';
import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { UI_ORIGINS } from '../managed/config';
import { ErrorLine } from '../managed/ui';
import { OFFER_LINK } from '../managed/useReach';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { switchColors } from '../ui/switchColors';
import { type HomeAccount, ownLinkAccountView, useHomeAccount } from './account';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

export function OwnLinkPart({
  here,
  first = false,
  offerLink = OFFER_LINK,
}: {
  here: HomeBoxHere;
  first?: boolean;
  /** Whether the phone may sign the person up for Link (never on the iPhone); a test sets it. */
  offerLink?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const read = useHomeOwnLink(here.app, here.state.phase === 'open');
  const set = useHomeOwnLinkSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  const view = homeOwnLinkView(read.data, rawLocale, { offerLink });
  const account = useHomeAccount();
  const more = ownLinkAccountView(read.data, {
    carried: false,
    account: account !== null,
    offerLink,
    locale: rawLocale,
  });
  useKeepOwnLink(here, read.data);
  // While the change goes, the switch stands where it was put.
  const on = set.isPending && set.variables ? set.variables.on : view.on;
  const change = (next: boolean) => {
    setProblem(null);
    set.mutate({ on: next }, { onError: (e) => setProblem(homeAppErrorText(e, { locale: rawLocale })) });
  };
  return (
    <View
      testID="homebox-own-link"
      style={{
        paddingHorizontal: 16,
        paddingVertical: 13,
        gap: 4,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={14} weight={600} accessibilityRole="header">
        {view.label}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            <Text size={14} lh={1.5} weight={600} color={theme.colors.ink}>
              {view.lead}
            </Text>
            {` ${view.text}`}
          </Text>
          {view.note ? (
            <Text size={13} lh={1.4} color={theme.colors.mut} testID="homebox-own-link-state">
              {view.note}
            </Text>
          ) : null}
          {view.finish ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {view.finish}
            </Text>
          ) : null}
        </View>
        <Switch
          value={on}
          onValueChange={change}
          disabled={!read.data || set.isPending}
          accessibilityLabel={view.label}
          accessibilityRole="switch"
          {...switchColors(theme, on)}
          style={{ minHeight: 44 }}
        />
      </View>
      {more.getUpdates ? (
        <Text size={13} lh={1.4} color={theme.colors.ink2} testID="homebox-own-link-updates">
          {more.getUpdates}
        </Text>
      ) : null}
      <ErrorLine text={problem} />
      {more.pending ? (
        <PendingCode
          code={more.pending.code}
          until={more.pending.until}
          account={more.canAdd ? account : null}
          onAdded={() => void read.refetch()}
        />
      ) : null}
    </View>
  );
}

/** What the Home box says of its own Link, kept in the phone's list so the next session can go straight there. */
function useKeepOwnLink(here: HomeBoxHere, data: OwnLinkRead | undefined) {
  const own = useHomeDevice()?.own ?? null;
  const { box, entry } = here;
  useEffect(() => {
    // The Home box as the phone's list has it (from its own record or a Whombat that links it).
    if (!own || !data || !entry) return;
    const next = ownHomeBoxWithLink(own.list().find((b) => b.box === box) ?? null, entry, data);
    if (next) own.put(next);
  }, [own, box, entry, data]);
}

/**
 * The own Link offered to the owner right after they claimed the Home box: why in one line, “Turn on its own Link” and
 * “Not now”. Turned on, the code that adds it to their Whombat account shows as in Settings. `onAnswered` hears the
 * owner's choice, and that the Link was on already.
 */
export function OwnLinkOffer({
  here,
  offerLink = OFFER_LINK,
  onAnswered,
}: {
  here: HomeBoxHere;
  /** Whether the phone may sign the person up for Link (never on the iPhone); a test sets it. */
  offerLink?: boolean;
  onAnswered: (on: boolean) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).standalone.phone;
  const read = useHomeOwnLink(here.app, here.state.phase === 'open');
  const set = useHomeOwnLinkSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  const account = useHomeAccount();
  const view = homeOwnLinkView(read.data, rawLocale);
  const more = ownLinkAccountView(read.data, {
    carried: false,
    account: account !== null,
    offerLink,
    locale: rawLocale,
  });
  useKeepOwnLink(here, read.data);
  const on = view.on || set.isSuccess;
  const answered = useRef(onAnswered);
  answered.current = onAnswered;
  // On already (claimed again, or switched on elsewhere): nothing to ask.
  const wasOn = read.data?.on === true && !set.isSuccess;
  useEffect(() => {
    if (wasOn) answered.current(true);
  }, [wasOn]);
  const turnOn = () => {
    setProblem(null);
    set.mutate(
      { on: true },
      {
        onSuccess: () => answered.current(true),
        onError: (e) => setProblem(homeAppErrorText(e, { locale: rawLocale })),
      },
    );
  };
  return (
    <View
      testID="homebox-own-link-offer"
      style={{ padding: 16, gap: 10, borderRadius: theme.radii.panel, backgroundColor: theme.colors.sf }}
      accessibilityLiveRegion="polite"
    >
      <Text size={15.5} weight={600} accessibilityRole="header">
        {on ? view.label : w.offerTitle}
      </Text>
      {on ? (
        (view.note ?? view.finish) ? (
          <Text size={14} lh={1.45} color={theme.colors.ink2}>
            {view.note ?? view.finish}
          </Text>
        ) : null
      ) : (
        <>
          <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
            {fillWords(w.offerLine, { home: here.name })}
          </Text>
          <ErrorLine text={problem} />
          <Button
            label={set.isPending ? w.offerTurning : w.offerOn}
            size="lg"
            busy={set.isPending}
            disabled={set.isPending}
            onPress={turnOn}
          />
          <Button
            label={w.offerLater}
            variant="quiet"
            disabled={set.isPending}
            onPress={() => answered.current(false)}
          />
        </>
      )}
      {on && more.pending ? (
        <PendingCode
          code={more.pending.code}
          until={more.pending.until}
          account={more.canAdd ? account : null}
          onAdded={() => void read.refetch()}
        />
      ) : null}
    </View>
  );
}

/**
 * The code that adds the Home box's own Link to the person's Whombat account, as its screen shows it; with an account,
 * “Add to my account” confirms it there (the Subscription Terms ticked first when the account asks for them, and what
 * one more box adds to the price said first, as the account site's Add does), and the part asks the Home box again
 * until its Link connects. Only where the phone may sell Link: elsewhere `account` is null.
 */
function PendingCode({
  code,
  until,
  account,
  onAdded,
}: {
  code: string;
  until: string;
  account: HomeAccount | null;
  onAdded: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).standalone.phone;
  const [lookup, setLookup] = useState<LinkLookup | null>(null);
  const [plan, setPlan] = useState<Pick<LinkAccount, 'plan' | 'offer'> | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Which box the code is and the terms to accept, asked once for each code.
  useEffect(() => {
    if (!account) return;
    let live = true;
    setLookup(null);
    account.lookup(code).then(
      (found) => live && setLookup(found),
      (e: unknown) => live && setProblem(linkAccountErrorText(e, rawLocale)),
    );
    // The plan only adds the price line: without it the code is still added.
    account.plan?.().then(
      (got) => live && setPlan(got),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [account, code, rawLocale]);
  // Added: the Home box hears it from the account service and its Link connects; ask it again until the code goes.
  const again = onAdded;
  useEffect(() => {
    if (!added) return;
    const timer = setInterval(again, 3_000);
    return () => clearInterval(timer);
  }, [added, again]);
  const askTerms = lookup !== null && !lookup.linked && lookup.termsVersion !== undefined;
  const extra = lookup && !lookup.linked ? linkAddBoxLine(lookup, plan?.plan, plan?.offer, rawLocale) : null;
  const add = async () => {
    if (!account || !lookup) return;
    setBusy(true);
    setProblem(null);
    try {
      // The terms this app shows; control refuses another version.
      await account.confirm(lookup.code, askTerms ? { version: SUBSCRIPTION_TERMS_VERSION } : undefined);
      setAdded(true);
      onAdded();
    } catch (e) {
      setProblem(linkAccountErrorText(e, rawLocale));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      testID="homebox-own-link-pending"
      style={{
        marginTop: 10,
        padding: 14,
        gap: 8,
        borderRadius: theme.radii.panel,
        backgroundColor: theme.colors.sf2,
      }}
      accessibilityLiveRegion="polite"
    >
      <Text size={14} weight={600} accessibilityRole="header">
        {w.pendingTitle}
      </Text>
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {w.pendingLine}
      </Text>
      <Text size={22} weight={500} mono tracking={0.08} selectable style={{ textAlign: 'center' }}>
        {code}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {until}
      </Text>
      {added ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {w.added}
        </Text>
      ) : account ? (
        <>
          {lookup?.trial ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {w.trial}
            </Text>
          ) : null}
          {extra ? (
            <Text size={13} lh={1.4} color={theme.colors.mut} testID="homebox-own-link-extra">
              {extra}
            </Text>
          ) : null}
          {askTerms ? <SubscriptionTermsCheck checked={agreed} onChange={setAgreed} /> : null}
          <Button
            label={busy ? w.adding : w.addToAccount}
            size="lg"
            busy={busy}
            disabled={!lookup || busy || (askTerms && !agreed)}
            onPress={() => void add()}
          />
        </>
      ) : (
        // No way to add it here (the iPhone never sells Link, or no account): where the person enters it.
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {w.pendingWhere}
        </Text>
      )}
      <ErrorLine text={problem} />
    </View>
  );
}

/** “I agree to the Whombat Subscription Terms”: unticked, before “Add to my account”; the terms open in the browser. */
function SubscriptionTermsCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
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
