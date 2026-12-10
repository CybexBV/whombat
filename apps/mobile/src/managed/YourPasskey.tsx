/**
 * Your passkey in the phone app (Whombat docs/decisions/one-passkey.md, docs/app/decisions/one-passkey.md): setting it
 * up on the open Whombat (the person's own passkey first, a new one only when they picked none), linking it to every
 * other Whombat this phone is in, and to the person's Home boxes, with one touch, its row in Sign-in and security with Remove (only the caller's own: a
 * member sees theirs), “Use your passkey here too” in the strip, and the screens of a sign-in with it.
 * The steps are the shared client's; the phone's own logic is `yourPasskey.ts`.
 */
import { createClient, myRoleIn } from '@whombat/client';
import {
  type ApplianceSummary,
  ago,
  bindYourKey,
  type ControlApi,
  isPersonalPasskey,
  type KnownAppliance,
  linkPersonalPasskey,
  type ManagedWhombats,
  type PersonalPasskeyStep,
  type PersonalPasskeyTarget,
  passkeyCopy,
  passkeyErrorText,
  passkeyMeta,
  personalPasskeyOutcomeWords,
  personalPasskeyWords,
  personalSetupAfter,
  publishPersonalPasskeyList,
  setUpPersonalPasskeyHere,
} from '@whombat/client/managed';
import {
  type ApplianceSession,
  type ConnectionState,
  type PasskeysList,
  sessionOps,
} from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { HOSTED_APP_RP_ID, protocolAtLeast, UNIFIED_APP_MINOR } from '@whombat/protocol/session';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { useIsOwner } from '../data/role';
import { useHomeLinkTargets } from '../homeBoxApp/passkeyLink';
import { mobileTranslator, useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button, Loading } from '../ui/primitives';
import { useManagedOrThrow } from './context';
import { loadEndpointKey, phoneLabel } from './env';
import { PASSKEYS, PERSONAL_LIST, PERSONAL_NUDGE } from './passkeyEnv';
import { Card, Frame, Row } from './ui';
import {
  missingPasskey,
  type PersonalOutcomeRow,
  personalPasskeyHere,
  phonePersonalProblem,
  yourPasskeyText,
} from './yourPasskey';

/** The account a session acts as on its Whombat, once it is open. */
function accountOf(state: ConnectionState): string | null {
  return state.status === 'open' ? (state.info.account?.id ?? null) : null;
}

/** The caller's own passkeys of yours in `list` (`passkeys.list` holds only the caller's). */
export function myPersonalPasskeys(list: PasskeysList | null, me: string | null) {
  return (list?.passkeys ?? []).filter((p) => isPersonalPasskey(p) && p.accountId === me);
}

/** What the phone says while a step waits for the person's touch. */
function promptText(step: PersonalPasskeyStep, locale?: string | null): string {
  return personalPasskeyWords(locale).prompts[step];
}

/* Setting it up on this Whombat ------------------------------------------------------------------------------ */

export interface PhonePersonalSetup {
  /** `link`: ask for the person's passkey; `make`: they picked none, so make one. */
  way: 'link' | 'make';
  busy: boolean;
  prompt: string | null;
  problem: string | null;
  /** Sets it up here; true once it opens this Whombat. */
  run(): Promise<boolean>;
  /** Back to asking for an existing passkey (“I have one: try again”). */
  again(): void;
}

/**
 * Sets your passkey up on the open Whombat: the person's own passkey first, linked with one touch; none picked
 * (or the sheet dismissed: iOS can't tell them apart), or one that opens no Whombat, turns the action into “Make my
 * passkey”. `armBackups` only for the
 * Whombat's own person: the same touch gives it its backup key (a member's session refuses it anyway).
 */
export function usePhonePersonalSetup(input: {
  session: ApplianceSession | null;
  appliance: string;
  endpoint: string | null;
  armBackups: boolean;
  control?: Partial<Pick<ControlApi, 'session' | 'personalPasskeyPut' | 'yourKey' | 'setYourKey'>>;
  onDone?: (way: 'linked' | 'made') => void;
}): PhonePersonalSetup {
  const { rawLocale } = useI18n();
  const { session, appliance, endpoint, armBackups, control } = input;
  const done = useRef(input.onDone);
  done.current = input.onDone;
  const [way, setWay] = useState<'link' | 'make'>('link');
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useCallback(async () => {
    if (!session || !endpoint || !PASSKEYS) return false;
    setBusy(true);
    setProblem(null);
    try {
      const [hint, cloudSession] = await Promise.all([
        control?.yourKey?.().catch(() => null),
        control?.session?.().catch(() => null),
      ]);
      const made = await setUpPersonalPasskeyHere({
        session,
        platform: PASSKEYS,
        appliance,
        endpoint,
        name: phoneLabel(rawLocale),
        armBackups,
        rpId: HOSTED_APP_RP_ID,
        list: PERSONAL_LIST.get(),
        credentialId: hint?.credentialId ?? null,
        ...(hint ? { excludeCredentialIds: [hint.credentialId] } : {}),
        ...(cloudSession?.account.accountId ? { bindAccountId: cloudSession.account.accountId } : {}),
        way,
        onPrompt: (step) => setPrompt(promptText(step, rawLocale)),
      });
      PERSONAL_LIST.put(made.list, [{ appliance, kind: 'linked' }]);
      if (control?.personalPasskeyPut) void publishPersonalPasskeyList(control, made.list);
      if (made.yourKeyBind) void bindYourKey(control, made.yourKeyBind);
      setWay('link');
      done.current?.(made.way);
      return true;
    } catch (error) {
      // No passkey picked, or one that opens nothing: making one is the way on.
      const next = personalSetupAfter(error, way, (e) => phonePersonalProblem(e, rawLocale), rawLocale);
      setWay(next.way);
      setProblem(next.problem);
      return false;
    } finally {
      setBusy(false);
      setPrompt(null);
    }
  }, [session, endpoint, appliance, armBackups, control, way, rawLocale]);
  const again = useCallback(() => {
    setWay('link');
    setProblem(null);
  }, []);
  return { way, busy, prompt, problem, run, again };
}

/* Linking it to the other Whombats this phone is in ----------------------------------------------------------- */

/** A Whombat this phone is in that the list it keeps doesn't name yet. */
interface Missing {
  known: KnownAppliance;
  name: string | null;
}

/** Whether the account is the Whombat's own person there: only then does the touch give it its backup key. */
async function ownerThere(session: ApplianceSession): Promise<boolean> {
  try {
    const me = await createClient({ session }).me.get({ deadlineMs: 8_000 });
    return myRoleIn(me, me.memberships[0]?.burrowSlug ?? '').role === 'owner';
  } catch {
    return false;
  }
}

/** This phone's Whombat key, to prove on a Home box the touch that names it; null when it isn't the session's. */
async function phoneWhombatKey(endpoint: string) {
  try {
    const key = await loadEndpointKey();
    return key.peerId === endpoint ? key.identity : null;
  } catch {
    return null;
  }
}

/**
 * The other Whombats this phone is in without your passkey (by the list it keeps), and the person's Home boxes it
 * doesn't name yet, and one touch that links it on all of them and on this one: each other Whombat over a session of its
 * own, closed afterwards, each Home box over the person's own session with it (the touch names this phone's Whombat key,
 * so each gets that key's proof); one that doesn't answer is “not reached yet” while the rest link.
 */
function useLinkEverywhere(input: {
  whombats: ManagedWhombats;
  session: ApplianceSession;
  appliance: string;
  name: string | null;
  endpoint: string;
  owner: boolean;
  /** Your passkey is linked here, so the phone may offer the rest. */
  linkedHere: boolean;
  /** Control, which takes the newer list and account key hint from the phone too. */
  control?: Partial<Pick<ControlApi, 'session' | 'personalPasskeyPut' | 'yourKey' | 'setYourKey'>>;
}) {
  const { rawLocale } = useI18n();
  const { whombats, session, appliance, name, endpoint, owner, linkedHere } = input;
  const [missing, setMissing] = useState<Missing[]>([]);
  const [epoch, setEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const homes = useHomeLinkTargets(PERSONAL_LIST, linkedHere && !!PASSKEYS, epoch);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `epoch` reads the kept list again after a link.
  useEffect(() => {
    if (!linkedHere || !PASSKEYS || !whombats.connect) {
      setMissing([]);
      return;
    }
    let live = true;
    void whombats.list().then(
      (all: ApplianceSummary[]) => {
        if (!live) return;
        const known = all.flatMap((a) => {
          const k = whombats.known(a.device);
          // Only a Whombat whose identity this phone pinned, and the directory still names alike.
          return k?.enrolled && k.peerId === a.contentPeerId ? [{ ...k, listedName: a.name ?? k.name }] : [];
        });
        setMissing(
          missingPasskey(known, PERSONAL_LIST.get(), appliance, PERSONAL_LIST.unlinked()).map((k) => ({
            known: k,
            name: k.listedName,
          })),
        );
      },
      () => live && setMissing([]),
    );
    return () => {
      live = false;
    };
  }, [whombats, appliance, linkedHere, epoch]);
  const run = async () => {
    if (!PASSKEYS || missing.length + homes.missing.length === 0) return;
    setBusy(true);
    setSaid(null);
    const opened: ApplianceSession[] = [];
    let releaseHomes = () => {};
    try {
      const atHome = await homes.open();
      releaseHomes = atHome.release;
      const others = missing.flatMap((m) => {
        const s = whombats.connect?.(m.known.device) ?? null;
        if (!s) return [];
        opened.push(s);
        s.connect();
        return [{ m, s }];
      });
      const targets: PersonalPasskeyTarget[] = [
        { appliance, session, name, armBackups: owner },
        ...(await Promise.all(
          others.map(
            async ({ m, s }): Promise<PersonalPasskeyTarget> => ({
              appliance: m.known.peerId,
              session: s,
              name: m.name,
              armBackups: await ownerThere(s),
            }),
          ),
        )),
        ...atHome.targets,
      ];
      const [hint, cloudSession] = await Promise.all([
        input.control?.yourKey?.().catch(() => null),
        input.control?.session?.().catch(() => null),
      ]);
      const linked = await linkPersonalPasskey({
        targets,
        platform: PASSKEYS,
        endpoint,
        ...(atHome.targets.length > 0 && { endpointKey: await phoneWhombatKey(endpoint) }),
        name: phoneLabel(rawLocale),
        rpId: HOSTED_APP_RP_ID,
        list: PERSONAL_LIST.get(),
        credentialId: hint?.credentialId ?? null,
        ...(cloudSession?.account.accountId ? { bindAccountId: cloudSession.account.accountId } : {}),
        onPrompt: (step) => setPrompt(promptText(step, rawLocale)),
      });
      PERSONAL_LIST.put(linked.list, linked.outcomes);
      if (input.control) {
        if (input.control.personalPasskeyPut) void publishPersonalPasskeyList(input.control, linked.list);
        if (linked.yourKeyBind) void bindYourKey(input.control, linked.yourKeyBind);
      }
      setSaid(personalPasskeyOutcomeWords(linked.outcomes, rawLocale));
      setEpoch((n) => n + 1);
    } catch (error) {
      setSaid(phonePersonalProblem(error, rawLocale));
    } finally {
      for (const s of opened) s.close();
      releaseHomes();
      setBusy(false);
      setPrompt(null);
    }
  };
  // The Whombats first, then the Home boxes, by name.
  const names = [...missing.map((m) => m.name), ...homes.missing.map((h) => h.name)];
  return { missing: names, busy, prompt, said, run };
}

/* Settings → Sign-in and security → PASSKEYS ----------------------------------------------------------------- */

/** A line under a row: what the phone asks for now, what went wrong, or what it did. */
function RowNote({ text }: { text: string | null | undefined }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text size={13} lh={1.4} color={theme.colors.ink2} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

/**
 * Your passkey's rows: “Your passkey · Opens every Whombat you’re in” with Remove (from this
 * Whombat only), then “Use your passkey on all your Whombats” while others this phone is in lack it; or “Set up your
 * passkey”. Only the caller's own. Nothing while the list loads, or when this phone can't use passkeys and has none here.
 */
export function YourPasskeyRows({
  list,
  onChanged,
  first = true,
}: {
  list: PasskeysList | null;
  /** The list changed: read it again. */
  onChanged: () => void;
  first?: boolean;
}) {
  const { rawLocale } = useI18n();
  const managed = useManagedOrThrow();
  const { session, connection, appliancePeerId, devicePeerId, applianceName, whombats } = managed;
  const owner = useIsOwner();
  const W = personalPasskeyWords(rawLocale);
  const P = yourPasskeyText(rawLocale);
  const C = passkeyCopy(rawLocale);
  const signInWords = unifiedWords(rawLocale).signIn;
  const [note, setNote] = useState<string | null>(null);
  const me = accountOf(connection);
  const mine = myPersonalPasskeys(list, me);
  const protocol = connection.status === 'open' ? connection.info.protocol : undefined;
  const supportsHostedRp = protocolAtLeast(protocol, UNIFIED_APP_MINOR);
  const hasHostedPasskey = mine.some((p) => p.rpId === HOSTED_APP_RP_ID);
  const personalControl = managed.control ?? managed.personalPasskeys;
  const setup = usePhonePersonalSetup({
    session,
    appliance: appliancePeerId,
    endpoint: devicePeerId,
    armBackups: owner,
    ...(personalControl && { control: personalControl }),
    onDone: (way) => {
      setNote(way === 'made' ? W.done.made : W.done.linked);
      PERSONAL_NUDGE.later(managed.applianceId, devicePeerId);
      onChanged();
    },
  });
  const everywhere = useLinkEverywhere({
    whombats,
    session,
    appliance: appliancePeerId,
    name: applianceName,
    endpoint: devicePeerId,
    owner,
    linkedHere: mine.length > 0,
    ...(personalControl && { control: personalControl }),
  });
  const remove = (id: string) =>
    Alert.alert(C.remove, W.settings.removeConfirm, [
      { text: mobileTranslator(rawLocale).t('managed2.cancel'), style: 'cancel' },
      {
        text: C.remove,
        style: 'destructive',
        onPress: () =>
          void sessionOps
            .passkeyRemove(session, id)
            .then(
              () => setNote(W.settings.removed),
              (e: unknown) => setNote(passkeyErrorText(e, rawLocale) ?? W.errors.failed),
            )
            .finally(onChanged),
      },
    ]);
  if (!list) return null;
  const make = setup.way === 'make';
  const setupRow =
    PASSKEYS && supportsHostedRp && !hasHostedPasskey ? (
      <Row
        first={first && mine.length === 0}
        dot="mut"
        dotLabel={mine.length > 0 ? W.settings.setUp : W.settings.none}
        title={mine.length > 0 ? W.settings.setUp : W.settings.none}
        body={make ? W.here.noneText : W.settings.noneMeta}
      >
        <RowNote text={setup.problem ?? setup.prompt ?? note} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingTop: 6 }}>
          <Button
            label={make ? W.here.make : W.settings.setUp}
            variant={make ? 'primary' : 'secondary'}
            busy={setup.busy}
            onPress={() => void setup.run()}
          />
          {make ? (
            <Button label={W.setup.again} variant="quiet" disabled={setup.busy} onPress={setup.again} />
          ) : null}
        </View>
      </Row>
    ) : null;
  if (mine.length > 0)
    return (
      <>
        {mine.map((p, i) => {
          const isEarlier = Boolean(supportsHostedRp && p.rpId && p.rpId !== HOSTED_APP_RP_ID);
          const title = isEarlier ? signInWords.earlierPasskey : W.settings.title;
          return (
            <Row
              key={p.id}
              first={first && i === 0}
              dot="ok"
              dotLabel={title}
              title={title}
              meta={`${W.settings.meta} · ${passkeyMeta(p, ago, rawLocale)}`}
              action={
                <Button
                  label={C.remove}
                  variant="secondary"
                  accessibilityHint={mobileTranslator(rawLocale).t('managed2.removesHint', {
                    name: title,
                  })}
                  onPress={() => remove(p.id)}
                />
              }
            >
              <RowNote text={note} />
            </Row>
          );
        })}
        {setupRow}
        {everywhere.missing.length > 0 ? (
          <Row
            first={false}
            title={P.linkAll}
            body={P.linkAllMeta(everywhere.missing.map((name) => name ?? P.unnamed))}
          >
            <RowNote text={everywhere.prompt ?? everywhere.said} />
            <View style={{ alignItems: 'flex-start', paddingTop: 6 }}>
              <Button
                label={W.here.use}
                variant="secondary"
                busy={everywhere.busy}
                onPress={() => void everywhere.run()}
              />
            </View>
          </Row>
        ) : everywhere.said ? (
          <Row first={false} title={P.linkAll}>
            <RowNote text={everywhere.said} />
          </Row>
        ) : null}
      </>
    );
  if (!PASSKEYS) return null;
  return (
    <Row
      first={first}
      dot="mut"
      dotLabel={W.settings.none}
      title={W.settings.none}
      body={make ? W.here.noneText : W.settings.noneMeta}
    >
      <RowNote text={setup.problem ?? setup.prompt ?? note} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingTop: 6 }}>
        <Button
          label={make ? W.here.make : W.settings.setUp}
          variant={make ? 'primary' : 'secondary'}
          busy={setup.busy}
          onPress={() => void setup.run()}
        />
        {make ? (
          <Button label={W.setup.again} variant="quiet" disabled={setup.busy} onPress={setup.again} />
        ) : null}
      </View>
    </Row>
  );
}

/**
 * PASSKEYS with your passkey only: for a member (their own) and on a Whombat this phone joined without an account,
 * where the account's passkeys don't apply (the person's own card holds these rows otherwise, `DevicesScreen`).
 */
export function YourPasskeyCard() {
  const { rawLocale } = useI18n();
  const { session, connection } = useManagedOrThrow();
  const [list, setList] = useState<PasskeysList | null>(null);
  const load = useCallback(() => {
    sessionOps.passkeysList(session).then(setList, () => setList(null));
  }, [session]);
  useEffect(load, [load]);
  if (!list || (!PASSKEYS && myPersonalPasskeys(list, accountOf(connection)).length === 0)) return null;
  return (
    <Card label={passkeyCopy(rawLocale).section}>
      <YourPasskeyRows list={list} onChanged={load} />
    </Card>
  );
}

/* “Use your passkey here too” ------------------------------------------------------------------------------- */

/** The strip's line, in the shape the passkey nudge has. */
export interface PersonalNudgeState {
  busy: boolean;
  said: string | null;
  text: string;
  label: string;
  laterLabel: string;
  disabled: boolean;
  add: () => void;
  later: () => void;
}

/**
 * “Use your passkey here too” once this phone is in a Whombat with its own address where the person (or a member) has
 * none of theirs linked yet: their passkey first, “Make my passkey” when they picked none; Not now puts it off for this
 * Whombat and phone key. Null while hidden, or where this phone can't do it (no passkeys with PRF here).
 */
export function usePersonalNudge(input: {
  session: ApplianceSession;
  appliance: KnownAppliance;
  endpoint: string;
  open: boolean;
  me: string | null;
  /** The Whombat's own person (the role the session's gate learned): only then are backups armed. */
  owner: () => boolean;
  /** Control, so setting up a key from the nudge strip also publishes the list and binds `yourKey`. */
  control?: Partial<Pick<ControlApi, 'session' | 'personalPasskeyPut' | 'yourKey' | 'setYourKey'>>;
}): PersonalNudgeState | null {
  const { rawLocale } = useI18n();
  const { session, appliance, endpoint, open, me, owner, control } = input;
  const W = personalPasskeyWords(rawLocale);
  const here = personalPasskeyHere(appliance.ownAddress);
  const due = !!PASSKEYS?.prf && open && !!me && here && PERSONAL_NUDGE.shows(appliance.device, endpoint);
  const [shown, setShown] = useState(false);
  const hide = useCallback(() => {
    PERSONAL_NUDGE.later(appliance.device, endpoint);
    setShown(false);
  }, [appliance.device, endpoint]);
  const setup = usePhonePersonalSetup({
    session,
    appliance: appliance.peerId,
    endpoint,
    armBackups: owner(),
    ...(control ? { control } : {}),
    onDone: hide,
  });
  useEffect(() => {
    if (!due) return;
    let live = true;
    sessionOps.passkeysList(session).then(
      (list) => {
        if (live) setShown(myPersonalPasskeys(list, me).length === 0);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [due, session, me]);
  if (!shown || !due) return null;
  const make = setup.way === 'make';
  return {
    busy: setup.busy,
    said: setup.problem ?? setup.prompt,
    text: make ? W.here.noneText : W.here.text,
    label: make ? W.here.make : W.here.use,
    laterLabel: W.here.later,
    disabled: false,
    add: () => void setup.run(),
    later: hide,
  };
}

/* Signing in with it ---------------------------------------------------------------------------------------- */

/**
 * “Sign in with your passkey”: one touch opens every Whombat you're in. What failed is said in `onError`'s line;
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

/** While the phone signs in with your passkey and opens the Whombats of its list. */
export function YourPasskeyProgressScreen({ step }: { step: 'signing_in' | 'opening' }) {
  const { rawLocale } = useI18n();
  const W = personalPasskeyWords(rawLocale);
  const P = yourPasskeyText(rawLocale);
  return (
    <Frame title={step === 'opening' ? P.opening : W.signIn.signingIn}>
      <Loading />
    </Frame>
  );
}

/**
 * How a sign-in with your passkey went, per Whombat, when something didn't open: Continue into those that did (or the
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
