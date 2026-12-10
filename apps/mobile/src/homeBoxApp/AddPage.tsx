/**
 * Add a Whombat Home, on the phone (docs/decisions/home.md, the Home box mock's phone screens): this phone, or one of
 * your own Whombats on the home's network (when there is more than one way; this phone first and chosen, as a Home box
 * needs no Whombat), and the Home boxes showing letters there are listed under ON YOUR HOME NETWORK; this phone looks
 * on its own Wi-Fi, and where it can't, the person types the address the Home box's screen shows. Type the six letters
 * on its screen (six boxes, three and three) and your name, and join: from this phone straight to the Home box, or
 * through the Whombat. The first to join claims it as owner and is offered its own Link there and then, to reach it from
 * outside the home; anyone after waits up to ten minutes for the owner's yes,
 * and reads the owner the code on this screen so they know it's them. Once in, the person is offered to use their
 * passkey there (skippable), and the Home box goes in the phone's own list and opens. Someone already on it adds this
 * phone with the owner's invite link instead: at home through a Whombat that sees it, else straight at the Home box's
 * own address when the invite carries one. A Home box on the Wi-Fi whose key this phone already knows (your passkey's
 * list, its own Home list) also takes the person's passkey, with no internet needed. An owner or admin whose Whombat
 * reaches a Home Assistant that works reads so on the last screen, and Open goes into the move from it.
 */
import { homeLettersInput, homeLettersReady, homeSince, PAIR_LETTERS_LENGTH } from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  fillWords,
  type HomeRole,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxHandleOf,
  homeBoxName,
  homeNetworkAddressOf,
  type InviteThroughOutcome,
  type JoinThroughOutcome,
  ownHomeBoxFromPasskey,
  ownLinkHostOf,
  readHomeInviteLink,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import { personalPasskeyProblem } from '@whombat/client/managed';
import { fingerprint as fingerprintOf } from '@whombat/secure-channel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { ErrorLine, Field } from '../managed/ui';
import { SettingsPage } from '../settings/SettingsPages';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { Check } from '../ui/icons';
import { Button } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { Touchable } from '../ui/Touchable';
import {
  addSourceOf,
  addSourceOrder,
  knownNearbyPeer,
  offersOwnLink,
  PHONE_SOURCE as PHONE,
} from './addFlow';
import { useHomeDevice } from './device';
import { type HomeWhombat, useHomeBoxes } from './entries';
import { useHomeBoxScope } from './here';
import {
  demoJoinDeps,
  type FoundHomeBox,
  type HomeJoinDeps,
  type NearbyPasskeyOutcome,
  phoneJoinDeps,
} from './joinDeps';
import { useHomeMigrateJoined } from './migrateParts';
import { OwnLinkOffer } from './OwnLinkPart';
import { HomePasskeyOffer } from './PasskeyPart';
import { FieldLabel, Hint, HomeMark, Label, mixColor, NoteBox, PlainButton } from './parts';
import { HomeBoxScope } from './scope';

type Stage =
  | { stage: 'form' }
  | { stage: 'joining' }
  | { stage: 'waiting'; until: string; code: string; home: string }
  /**
   * In: `owner` when the person claimed it (or joined as its owner), who is offered its own Link; `role` theirs there,
   * as an owner or admin may move it over from Home Assistant.
   */
  | { stage: 'done'; box: string; text: string; home: string; owner: boolean; role: HomeRole };

export function HomeBoxAddPage({
  invite: givenInvite,
  defaultName = '',
  deps: givenDeps,
  offerLink,
  onOpen,
  back,
}: {
  /** An invite link (or its part after `#`) the page opened with. */
  invite?: string;
  defaultName?: string;
  /** How it finds and joins; the phone's own unless a test brings its own. */
  deps?: HomeJoinDeps;
  /** Whether the phone may sign the person up for Link (never on the iPhone); a test sets it. */
  offerLink?: boolean;
  /** Opens the Home box once the phone is on it; `migrate`: on into the move from Home Assistant. */
  onOpen: (box: string, migrate: boolean) => void;
  back?: string;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const words = homeBoxAppWords(rawLocale);
  const w = words.join;
  const s = words.standalone.phone;
  const device = useHomeDevice();
  const boxes = useHomeBoxes();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const deps = useMemo(
    () =>
      givenDeps ??
      (device?.demo
        ? demoJoinDeps()
        : device
          ? phoneJoinDeps({ device, sessionOf: boxes.sessionOf, locale: () => locale.current })
          : null),
    [givenDeps, device, boxes.sessionOf],
  );

  // The person's own Whombats that may carry a join: theirs, at Home API 2, answering now.
  const candidates = boxes.whombats.filter((x) => x.owner && x.speaks && x.online);
  const old = boxes.whombats.find((x) => x.owner && !x.speaks) ?? null;
  // This phone looks on its own Wi-Fi and joins straight: the way first, as a Home box needs no Whombat; the person's
  // Whombats are a choice after it.
  const phone = Boolean(deps?.findNearby && deps.joinDirect);
  const [picked, setPicked] = useState<string | null>(null);
  const source = addSourceOf({ picked, phone, whombats: candidates.map((x) => x.device) });
  const viaPhone = source === PHONE;
  const whombat: HomeWhombat | null = viaPhone ? null : (candidates.find((x) => x.device === source) ?? null);

  const [found, setFound] = useState<FoundHomeBox[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [handle, setHandle] = useState<string | null>(null);
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(defaultName);
  const [inviteText, setInviteText] = useState(givenInvite ?? '');
  const [byInvite, setByInvite] = useState(Boolean(givenInvite));
  const [stage, setStage] = useState<Stage>({ stage: 'form' });
  // Once in as an owner or admin: whether a Whombat of theirs reaches a Home Assistant to move the home over from.
  const done = stage.stage === 'done' ? stage : null;
  const moveLine = useHomeMigrateJoined(done ? { box: done.box, home: done.home, role: done.role } : null);
  // The own Link's offer after a claim: still asked, turned on, or “Not now”.
  const [offer, setOffer] = useState<'ask' | 'on' | 'later'>('ask');
  // “Use your passkey here” once in: still asked, or answered (what it did, null on “Not now”).
  const [passkeyStep, setPasskeyStep] = useState<{ asked: boolean; said: string | null }>({
    asked: true,
    said: null,
  });
  // “Sign in with your passkey” at a Home box on the Wi-Fi this phone knows.
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyProblem, setPasskeyProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Why this phone couldn't look on its Wi-Fi, and the address the person types instead.
  const [nearbyProblem, setNearbyProblem] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [addressText, setAddressText] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const look = async () => {
    if (!deps || (!whombat && !viaPhone)) return;
    setLooking(true);
    setError(null);
    setNearbyProblem(null);
    try {
      let list: FoundHomeBox[];
      if (viaPhone && deps.findNearby) {
        const nearby = await deps.findNearby();
        list = nearby.ok ? nearby.boxes : [];
        if (!nearby.ok) {
          setNearbyProblem(nearby.reason === 'denied' ? s.denied : s.unavailable);
          setTyping(true);
        }
      } else list = whombat ? await deps.find(whombat) : [];
      setFound(list);
      setHandle(list.length === 1 ? (list[0]?.box ?? null) : null);
    } catch (e) {
      setFound([]);
      setError(homeAppErrorText(e, { locale: rawLocale }));
    } finally {
      setLooking(false);
    }
  };
  // Look again whenever the Whombat that looks changes, or this phone looks instead.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the source stands for the Whombat or this phone
  useEffect(() => {
    setFound(null);
    setHandle(null);
    void look();
  }, [source, deps]);

  // An address the person typed: the Home box there, chosen, as if the phone had found it.
  const takeAddress = () => {
    const address = homeNetworkAddressOf(addressText);
    if (!address) {
      setAddressError(s.addressBad);
      return;
    }
    setAddressError(null);
    const typed: FoundHomeBox = {
      box: `${TYPED}${address}`,
      address,
      since: '',
      claimed: false,
      typed: true,
    };
    setFound((list) => [...(list ?? []).filter((f) => f.address !== address), typed]);
    setHandle(typed.box);
    setTyping(false);
  };

  const target = found?.find((f) => f.box === handle) ?? null;
  // The chosen Home box on the Wi-Fi, when this phone already knows its key: the person's passkey may let it in there.
  const nearbyPasskey = viaPhone && Boolean(deps?.signInNearby) && !byInvite;
  const knownPeer = useMemo(
    () =>
      nearbyPasskey
        ? knownNearbyPeer(target, [
            ...(device?.passkeys?.list.get()?.record.appliances ?? []),
            ...(device?.own.list().map((b) => b.box) ?? []),
          ])
        : null,
    [nearbyPasskey, target, device],
  );
  const ready = homeLettersReady(letters);
  const typedName = name.trim();

  const keep = (
    box: string,
    fingerprint: string,
    home: string,
    at: FoundHomeBox | null,
    host: string | null = null,
  ) => {
    device?.own.put({
      box,
      fingerprint,
      name: home,
      // Its handle as it announces itself: the first eight of its fingerprint, as the network list showed it.
      handle: at && !at.typed ? at.box : homeBoxHandleOf(fingerprint),
      address: at?.address ?? null,
      // An invite with the Home box's own address: the phone reaches it straight there from anywhere.
      ownLink: host !== null,
      host,
      joined: new Date().toISOString(),
    } as never);
    boxes.refresh();
  };

  // In with the passkey: kept with the address it answered at, and opened.
  const passkeyIn = async (peer: string, at: FoundHomeBox) => {
    if (!deps?.signInNearby) return;
    setPasskeyBusy(true);
    setPasskeyProblem(null);
    try {
      const got = await deps.signInNearby({ box: peer, address: at.address, handle: at.box });
      if (!got.ok) {
        const known = device?.own.list().find((b) => b.box === peer)?.name;
        const home = known ?? homeBoxName({ name: null, fingerprint: fingerprintOf(peer) });
        setPasskeyProblem(nearbyPasskeyText(got, home, rawLocale));
        return;
      }
      const was = device?.own.list().find((b) => b.box === peer);
      device?.own.put({
        ...(was ?? ownHomeBoxFromPasskey({ box: peer, name: got.name, host: null })),
        address: at.address,
        handle: at.box as never,
      });
      boxes.refresh();
      onOpen(peer, false);
    } finally {
      setPasskeyBusy(false);
    }
  };

  const finish = (outcome: JoinThroughOutcome) => {
    if (outcome.ok === true) {
      keep(outcome.box, outcome.fingerprint, outcome.home, target);
      const text =
        outcome.role === 'owner'
          ? fillWords(w.claimed, { home: outcome.home })
          : fillWords(w.joined, { home: outcome.home, role: words.roles.asWord[outcome.role] });
      setOffer('ask');
      setPasskeyStep({ asked: true, said: null });
      setStage({
        stage: 'done',
        box: outcome.box,
        text,
        home: outcome.home,
        owner: offersOwnLink(outcome.role),
        role: outcome.role,
      });
    } else if (outcome.ok === 'waiting') {
      setStage((cur) =>
        cur.stage === 'waiting'
          ? cur
          : { stage: 'waiting', until: outcome.until, code: '', home: outcome.home },
      );
    } else {
      setStage({ stage: 'form' });
      setError(homeAppErrorText(new HomeBoxV2Error(outcome.error), { locale: rawLocale }));
    }
  };

  const join = async () => {
    if (!deps || !target || !ready || !typedName) return;
    if (viaPhone ? !deps.joinDirect : !whombat) return;
    setError(null);
    setStage({ stage: 'joining' });
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    const onWaiting = (waiting: { until: string; code: string; home: string }) =>
      setStage({ stage: 'waiting', ...waiting });
    try {
      const outcome =
        viaPhone && deps.joinDirect
          ? await deps.joinDirect({
              address: target.address,
              letters: ready,
              name: typedName,
              onWaiting,
              signal: controller.signal,
            })
          : await deps.join({
              whombat: whombat as HomeWhombat,
              handle: target.box,
              letters: ready,
              name: typedName,
              onWaiting,
              signal: controller.signal,
            });
      if (!controller.signal.aborted) finish(outcome);
    } catch (e) {
      setStage({ stage: 'form' });
      setError(homeAppErrorText(e, { locale: rawLocale }));
    }
  };

  const takeInvite = async () => {
    const invite = readHomeInviteLink(inviteText);
    if (!invite) {
      setError(w.inviteBad);
      return;
    }
    const host = ownLinkHostOf(invite.host);
    const nearby = (whombat || viaPhone) && found ? found : [];
    if (!deps || (nearby.length === 0 && !host)) {
      setError(w.inviteNoRoute);
      return;
    }
    setError(null);
    setStage({ stage: 'joining' });
    // Done or refused: what the Home box said, kept with its own address when the invite carried one.
    const settle = (outcome: InviteThroughOutcome, at: FoundHomeBox | null) => {
      if (!outcome.ok) {
        setStage({ stage: 'form' });
        setError(homeAppErrorText(new HomeBoxV2Error(outcome.error), { locale: rawLocale }));
        return;
      }
      const fingerprint = fingerprintOf(outcome.box);
      const home =
        outcome.linked?.state === 'linked' ? outcome.linked.name : homeBoxName({ name: null, fingerprint });
      keep(outcome.box, fingerprint, home, at, host);
      setOffer('ask');
      setPasskeyStep({ asked: true, said: null });
      setStage({
        stage: 'done',
        box: outcome.box,
        text: t('homeBoxApp.inviteDone', { home }),
        home,
        owner: offersOwnLink(outcome.role),
        role: outcome.role,
      });
    };
    // At home: the invite names the Home box by its key; each one showing letters is tried until its key is the invite's.
    for (const f of nearby) {
      const outcome = await (whombat
        ? deps.invite({ whombat, handle: f.box, invite })
        : deps.inviteDirect({ whombat: null, invite, address: f.address })
      ).catch(() => null);
      if (!outcome) continue;
      if (!outcome.ok && outcome.error.code === 'invite' && outcome.error.problem === 'other_box') continue;
      settle(outcome, f);
      return;
    }
    // Away: straight at the Home box's own address, the chosen Whombat (one the person owns) becoming their link.
    if (host) {
      settle(await deps.inviteDirect({ whombat, invite }), null);
      return;
    }
    setStage({ stage: 'form' });
    setError(w.inviteNoRoute);
  };

  const frame = (children: React.ReactNode, title = byInvite ? w.inviteTitle : w.title) => (
    <SettingsPage title={title} titleSize={28} back={back ?? w.cancel}>
      {children}
    </SettingsPage>
  );

  if (!deps) return frame(null);
  // An invite may go straight to the Home box's own address: it needs no Whombat on the home network.
  if (!source && !byInvite)
    return frame(
      <Text size={15} lh={1.5} color={theme.colors.ink2}>
        {old ? fillWords(w.oldWhombat, { whombat: old.name }) : w.needsWhombat}
      </Text>,
    );

  if (stage.stage === 'waiting')
    return frame(
      <View style={{ gap: 16 }} accessibilityLiveRegion="polite">
        <Text size={15.5} lh={1.45} color={theme.colors.ink2}>
          {w.waitingLine}
        </Text>
        {stage.code ? (
          <View style={{ padding: 16, borderRadius: theme.radii.panel, backgroundColor: theme.colors.sf2 }}>
            <Text size={22} weight={500} mono tracking={0.08} selectable style={{ textAlign: 'center' }}>
              {stage.code}
            </Text>
          </View>
        ) : null}
        <Text size={15.5} lh={1.45} color={theme.colors.ink2}>
          {`${fillWords(w.waitingUntil, { time: homeSince(stage.until, { locale: rawLocale }) })} ${w.waitingLeave}`}
        </Text>
        <Button
          label={w.close}
          variant="secondary"
          size="lg"
          style={{ marginTop: 8 }}
          onPress={() => {
            stop.current?.abort();
            setStage({ stage: 'form' });
          }}
        />
      </View>,
      w.waitingTitle,
    );

  if (stage.stage === 'done') {
    // First “Use your passkey here” (where this phone has passkeys), then the own Link for an owner.
    const passkeyAsking = Boolean(device?.passkeys) && passkeyStep.asked;
    const asking = passkeyAsking || (stage.owner && offer === 'ask');
    return frame(
      <View style={{ gap: 12 }} accessibilityLiveRegion="polite">
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: mixColor(theme.colors.ok, theme.colors.bg, 0.18),
          }}
        >
          <Check size={22} color={theme.colors.okText} strokeWidth={2.25} />
        </View>
        <Text size={21} weight={700} lh={1.3} accessibilityRole="header">
          {stage.text}
        </Text>
        {passkeyStep.said ? (
          <Text size={15.5} lh={1.45} color={theme.colors.ink2}>
            {passkeyStep.said}
          </Text>
        ) : null}
        {passkeyAsking || (stage.owner && offer !== 'later') ? (
          // Each offered once over the Home box's own session, one scope for both: the person's passkey (their other
          // devices get in with it), then its own Link (the way to it from outside the home).
          <HomeBoxScope box={stage.box}>
            {passkeyAsking && device ? (
              <PasskeyOfferHere
                device={device}
                onAnswered={(said) => setPasskeyStep({ asked: false, said })}
              />
            ) : (
              <OfferHere
                {...(offerLink !== undefined && { offerLink })}
                onAnswered={(on) => setOffer(on ? 'on' : 'later')}
              />
            )}
          </HomeBoxScope>
        ) : null}
        {asking ? null : (
          <>
            <Text size={15.5} lh={1.45} color={theme.colors.ink2}>
              {w.findIt}
            </Text>
            {moveLine ? (
              <Text size={15.5} lh={1.45} color={theme.colors.ink2} testID="home-add-ha">
                {moveLine}
              </Text>
            ) : null}
            <Button
              label={fillWords(w.open, { home: stage.home })}
              size="lg"
              style={{ marginTop: 8 }}
              onPress={() => onOpen(stage.box, moveLine !== null)}
            />
          </>
        )}
      </View>,
    );
  }

  const busy = stage.stage === 'joining';
  return frame(
    <View style={{ gap: 22 }}>
      {candidates.length + (phone ? 1 : 0) > 1 ? (
        <RadioCards
          label={w.through}
          options={addSourceOrder({ phone, whombats: candidates.map((c) => c.device) }).map((value) =>
            value === PHONE
              ? { value, title: s.thisPhone, line: s.thisPhoneLine }
              : { value, title: candidates.find((c) => c.device === value)?.name ?? value },
          )}
          value={source ?? ''}
          onChange={setPicked}
        />
      ) : null}

      {whombat || viaPhone ? (
        <View style={{ gap: 10 }}>
          <Label>{w.onNetwork}</Label>
          {looking || found === null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
              <ActivityIndicator color={theme.colors.mut} />
              <Text size={14} color={theme.colors.mut}>
                {w.looking}
              </Text>
            </View>
          ) : found.length === 0 ? (
            <View style={{ gap: 12 }}>
              <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
                {viaPhone ? (nearbyProblem ?? s.none) : fillWords(w.none, { whombat: whombat?.name ?? '' })}
              </Text>
              <View style={{ flexDirection: 'row' }}>
                <PlainButton label={w.lookAgain} onPress={() => void look()} />
              </View>
            </View>
          ) : (
            <View style={{ gap: 8 }} accessibilityRole={found.length > 1 ? 'radiogroup' : undefined}>
              {found.length > 1 ? <Hint>{w.which}</Hint> : null}
              {found.map((f) => (
                <FoundRow
                  key={f.box}
                  title={fillWords(w.boxAt, { address: f.address })}
                  line={f.typed ? null : f.claimed ? w.hasOwner : w.isNew}
                  chosen={f.box === handle}
                  choosable={found.length > 1 && !byInvite}
                  onPress={() => setHandle(f.box)}
                />
              ))}
            </View>
          )}
          {viaPhone && !looking && found !== null ? (
            typing ? (
              <View style={{ gap: 10 }}>
                <Field
                  label={s.address}
                  hint={s.addressHint}
                  placeholder="192.168.1.40"
                  value={addressText}
                  onChangeText={(v) => {
                    setAddressText(v);
                    setAddressError(null);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="numbers-and-punctuation"
                  onSubmitEditing={takeAddress}
                />
                <ErrorLine text={addressError} />
                <Button
                  label={s.useAddress}
                  variant="secondary"
                  disabled={addressText.trim().length === 0}
                  onPress={takeAddress}
                />
              </View>
            ) : (
              <View style={{ flexDirection: 'row' }}>
                <PlainButton label={s.typeAddress} onPress={() => setTyping(true)} />
              </View>
            )
          ) : null}
          {knownPeer && target ? (
            // A Home box whose key this phone knows: the person's passkey lets this phone in, without the internet.
            <View testID="homebox-nearby-passkey" style={{ gap: 10 }} accessibilityLiveRegion="polite">
              <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
                {fillWords(words.passkey.signInLine, {
                  home:
                    device?.own.list().find((b) => b.box === knownPeer)?.name ??
                    homeBoxName({ name: null, fingerprint: fingerprintOf(knownPeer) }),
                })}
              </Text>
              <ErrorLine text={passkeyProblem} />
              <Button
                label={passkeyBusy ? words.passkey.signingIn : words.passkey.signIn}
                variant="secondary"
                size="lg"
                busy={passkeyBusy}
                disabled={busy}
                onPress={() => void passkeyIn(knownPeer, target)}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {byInvite ? (
        <View style={{ gap: 14 }}>
          <NoteBox>{w.inviteLead}</NoteBox>
          <Field
            label={w.inviteLink}
            value={inviteText}
            onChangeText={setInviteText}
            autoCapitalize="none"
            autoCorrect={false}
            mono
          />
          <ErrorLine text={error} />
          <Button
            label={busy ? w.busy : w.inviteSubmit}
            size="lg"
            busy={busy}
            disabled={inviteText.trim().length === 0}
            onPress={() => void takeInvite()}
          />
          <TextButton
            label={w.title}
            onPress={() => {
              setByInvite(false);
              setError(null);
            }}
          />
        </View>
      ) : (
        <>
          <View style={{ gap: 8 }}>
            <FieldLabel>{w.letters}</FieldLabel>
            <LetterBoxes
              label={w.letters}
              value={letters}
              onChange={(v) => setLetters(homeLettersInput(v))}
            />
            {device?.demo ? (
              <Text size={13} color={theme.colors.mut}>
                {fillWords(w.demoLetters, { letters: FAKE_HOME_LETTERS })}
              </Text>
            ) : null}
          </View>
          <View style={{ gap: 6, marginTop: -8 }}>
            <FieldLabel>{w.yourName}</FieldLabel>
            <TextInput
              value={name}
              onChangeText={setName}
              maxLength={80}
              autoCapitalize="words"
              accessibilityLabel={w.yourName}
              accessibilityHint={w.yourNameHint}
              placeholderTextColor={theme.colors.placeholder}
              selectionColor={theme.colors.brand}
              style={{
                height: 48,
                paddingHorizontal: 12,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                borderRadius: theme.radii.button,
                backgroundColor: theme.colors.bg,
                color: theme.colors.ink,
                fontFamily: nameFont.fontFamily,
                fontSize: nameFont.fontSize,
                includeFontPadding: false,
              }}
            />
            <Text size={13} color={theme.colors.mut}>
              {w.yourNameHint}
            </Text>
          </View>
          <View style={{ gap: 18, marginTop: -4 }}>
            {whombat ? (
              <NoteBox>{fillWords(w.note, { whombat: whombat.name })}</NoteBox>
            ) : viaPhone ? (
              <NoteBox>{s.note}</NoteBox>
            ) : null}
            <ErrorLine text={error} />
            <View style={{ gap: 6 }}>
              <Button
                label={busy ? w.busy : w.submit}
                size="lg"
                busy={busy}
                disabled={!target || !ready || !typedName}
                onPress={() => void join()}
              />
              <TextButton
                label={w.invite}
                onPress={() => {
                  setByInvite(true);
                  setError(null);
                }}
              />
            </View>
          </View>
        </>
      )}
    </View>,
  );
}

const nameFont = textMetrics({ size: 15, family: 'sans' });

/** The own Link's offer for the Home box the scope around it holds. */
function OfferHere({ offerLink, onAnswered }: { offerLink?: boolean; onAnswered: (on: boolean) => void }) {
  const here = useHomeBoxScope();
  if (!here) return null;
  return <OwnLinkOffer here={here} {...(offerLink !== undefined && { offerLink })} onAnswered={onAnswered} />;
}
/** “Use your passkey here” for the Home box the scope around it holds. */
function PasskeyOfferHere({
  device,
  onAnswered,
}: {
  device: NonNullable<ReturnType<typeof useHomeDevice>>;
  onAnswered: (said: string | null) => void;
}) {
  const here = useHomeBoxScope();
  if (!here) return null;
  return <HomePasskeyOffer here={here} device={device} onAnswered={onAnswered} />;
}

/** What “Sign in with your passkey” at a Home box on the Wi-Fi says when it didn't let this phone in; null: nothing. */
function nearbyPasskeyText(
  got: Extract<NearbyPasskeyOutcome, { ok: false }>,
  home: string,
  locale: string,
): string | null {
  const words = homeBoxAppWords(locale);
  switch (got.reason) {
    case 'cancelled':
      return null;
    case 'none':
      return fillWords(words.passkey.none, { home });
    case 'full':
      return fillWords(words.session.full, { home });
    case 'removed':
      return words.errors.removed;
    case 'unreachable':
      return words.errors.unreachable;
    default:
      return (got.error ? personalPasskeyProblem(got.error, locale) : null) ?? words.errors.failed;
  }
}

/** A typed address stands in the list by itself, never as a handle a Home box announces. */
const TYPED = 'typed:';

/** A Home box found on the home network: the house, “Home box at …” and whether it has an owner. */
function FoundRow({
  title,
  line,
  chosen,
  choosable,
  onPress,
}: {
  title: string;
  line: string | null;
  chosen: boolean;
  choosable: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const body = (
    <>
      <HomeMark size={30} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600}>
          {title}
        </Text>
        {line ? (
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {line}
          </Text>
        ) : null}
      </View>
      {choosable && chosen ? <Check size={18} color={theme.colors.ink} strokeWidth={2.25} /> : null}
    </>
  );
  const style = {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: choosable && chosen ? theme.colors.ink2 : theme.colors.line,
    borderRadius: theme.radii.panel,
    backgroundColor: theme.colors.sf,
  } as const;
  if (!choosable)
    return (
      <View accessible accessibilityLabel={line ? `${title}. ${line}` : title} style={style}>
        {body}
      </View>
    );
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole="radio"
      accessibilityState={{ selected: chosen }}
      accessibilityLabel={line ? `${title}. ${line}` : title}
      style={style}
    >
      {body}
    </Touchable>
  );
}

/**
 * The six letters on the Home box's screen as six boxes, three and three: one field under them takes the typing (and
 * a paste), the boxes show it, the next box to fill marked while it has the focus.
 */
function LetterBoxes({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInput>(null);
  const chars = [...value];
  return (
    <View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
      >
        {Array.from({ length: PAIR_LETTERS_LENGTH }, (_, i) => {
          const current = focused && i === Math.min(chars.length, PAIR_LETTERS_LENGTH - 1);
          return (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the boxes are the six places, in order
              key={i}
              style={{
                width: 48,
                height: 58,
                marginLeft: i === PAIR_LETTERS_LENGTH / 2 ? 10 : 0,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: current ? 2 : 1,
                borderColor: current ? theme.colors.ink : theme.colors.line2,
                borderRadius: theme.radii.buttonLarge,
                backgroundColor: theme.colors.bg,
              }}
            >
              <Text size={26} weight={500} mono maxFontSizeMultiplier={1.2}>
                {chars[i] ?? ''}
              </Text>
            </View>
          );
        })}
      </View>
      <TextInput
        ref={input}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={label}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        caretHidden
        maxLength={PAIR_LETTERS_LENGTH + 2}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          color: 'transparent',
          backgroundColor: 'transparent',
          fontSize: 1,
        }}
      />
    </View>
  );
}

/** “I have an invite link”: words in the brand colour, centred, 44 high. */
function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="fade"
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
    >
      <Text size={14.5} weight={600} color={theme.colors.brand}>
        {label}
      </Text>
    </Touchable>
  );
}
