/**
 * Claim an unclaimed Whombat Home in the person's Whombat Link, in Whombat Home's own app (docs/decisions/home.md,
 * docs/decisions/product-apps.md): the six letters on its screen and the person's name go straight to the
 * Home box at its own address (`wss://<host>/letters?claim=<secret>`), with no Whombat in between and from anywhere.
 * The first to do so becomes its owner; anyone after waits for the owner's yes, as on the home network. Once in, the
 * Home box goes in this phone's own list with its own address and its device id in the account, the person is offered
 * to use their passkey there (skippable), and it opens.
 */
import { homeLettersInput, homeLettersReady, homeSince } from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  fillWords,
  type HomeRole,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxHandleOf,
  type JoinDirectInput,
  type JoinThroughOutcome,
  joinDirectly,
  type PairLetters,
  type PeerIdString,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState } from '@whombat/client/home-box-app/react';
import { addText } from '@whombat/client/managed';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { ErrorLine, Field, Frame, Note } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { LetterBoxes } from './addParts';
import type { HomeDevice } from './device';
import type { HomeClaimTarget } from './homeLinkAccount';
import { nativeHomeDevice } from './native';
import { HomePasskeyOffer } from './PasskeyPart';
import { FieldLabel } from './parts';
import { holdPhoneHome } from './phoneHomes';

type Stage =
  | { stage: 'form' }
  | { stage: 'claiming' }
  | { stage: 'waiting'; until: string; code: string }
  | { stage: 'done'; box: string; home: string; role: HomeRole };

export function HomeLinkClaim({
  target,
  defaultName = '',
  device: givenDevice,
  join = joinDirectly,
  onOpen,
  onBack,
}: {
  target: HomeClaimTarget;
  /** The account's name, to start Your name with. */
  defaultName?: string;
  /** This phone's Home key and list; the phone's own unless a test brings its own. */
  device?: HomeDevice;
  /** How it claims; the client's own unless a test brings its own. */
  join?: (input: JoinDirectInput) => Promise<JoinThroughOutcome>;
  onOpen: (box: string) => void;
  onBack: () => void;
}) {
  const { rawLocale } = useI18n();
  const device = useMemo(() => givenDevice ?? nativeHomeDevice(), [givenDevice]);
  const words = homeBoxAppWords(rawLocale);
  const j = words.join;
  const add = addText(rawLocale).home;
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(defaultName);
  const [stage, setStage] = useState<Stage>({ stage: 'form' });
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const ready = homeLettersReady(letters);
  const typedName = name.trim();

  const claim = async () => {
    if (!ready || !typedName || stage.stage === 'claiming') return;
    setError(null);
    setStage({ stage: 'claiming' });
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    let out: JoinThroughOutcome;
    try {
      out = await join({
        transport: {
          ownLink: {
            ...(target.peerId ? { peerId: target.peerId } : {}),
            host: target.host,
            claim: target.claim,
          },
          ...(device.webSocket && { ownAddressSocket: device.webSocket }),
          ...(device.relaySocket && { relaySocket: device.relaySocket }),
          ...(device.openRelays && { openRelays: device.openRelays }),
        },
        ...(target.peerId ? { expectedHomeBoxPeerId: target.peerId as PeerIdString } : {}),
        whombat: null,
        letters: ready as PairLetters,
        name: typedName,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(rawLocale) },
        onWaiting: (w) => setStage({ stage: 'waiting', until: w.until, code: w.code }),
        lang: () => rawLocale,
        signal: controller.signal,
        ...(device.crypto && { crypto: device.crypto }),
      });
    } catch (e) {
      if (controller.signal.aborted) return;
      setStage({ stage: 'form' });
      setError(homeAppErrorText(e, { locale: rawLocale }));
      return;
    }
    if (controller.signal.aborted) return;
    if (out.ok === true) {
      device.own.put({
        box: out.box,
        fingerprint: out.fingerprint,
        name: out.home,
        handle: homeBoxHandleOf(out.fingerprint),
        address: null,
        // Claimed at its own address: this phone reaches it straight there from anywhere.
        ownLink: true,
        host: target.host,
        device: target.device,
        joined: new Date().toISOString(),
      } as never);
      if (device.passkeys) setStage({ stage: 'done', box: out.box, home: out.home, role: out.role });
      else onOpen(out.box);
      return;
    }
    if (out.ok === 'waiting') {
      setStage((now) => (now.stage === 'waiting' ? now : { stage: 'waiting', until: out.until, code: '' }));
      return;
    }
    if (out.error.code === 'wrong_letters') setLetters('');
    setStage({ stage: 'form' });
    setError(homeAppErrorText(new HomeBoxV2Error(out.error), { locale: rawLocale }));
  };

  if (stage.stage === 'done')
    return (
      <ClaimedHere
        box={stage.box}
        home={stage.home}
        role={stage.role}
        device={device}
        onOpen={() => onOpen(stage.box)}
      />
    );

  if (stage.stage === 'waiting')
    return (
      <Frame kicker={add.kicker} title={j.waitingTitle} sub={j.waitingLine}>
        <WaitingCode code={stage.code} />
        <Note
          text={`${fillWords(j.waitingUntil, { time: homeSince(stage.until, { locale: rawLocale }) })} ${j.waitingLeave}`}
        />
        <Button label={j.close} variant="secondary" size="lg" onPress={onBack} />
      </Frame>
    );

  const busy = stage.stage === 'claiming';
  return (
    <Frame kicker={add.kicker} title={add.claimTitle} sub={add.claimSub} back={{ onPress: onBack }}>
      <View style={{ gap: 8 }}>
        <FieldLabel>{j.letters}</FieldLabel>
        <LetterBoxes label={j.letters} value={letters} onChange={(v) => setLetters(homeLettersInput(v))} />
      </View>
      <Field
        label={j.yourName}
        hint={j.yourNameHint}
        value={name}
        onChangeText={setName}
        maxLength={80}
        autoCapitalize="words"
        autoComplete="name"
      />
      <ErrorLine text={error} />
      <Button
        label={busy ? add.claiming : add.claimButton}
        size="lg"
        busy={busy}
        disabled={!ready || !typedName}
        onPress={() => void claim()}
      />
    </Frame>
  );
}

/** The code the joiner reads out to the owner while the join waits for their yes. */
function WaitingCode({ code }: { code: string }) {
  const theme = useTheme();
  if (!code) return null;
  return (
    <View style={{ padding: 16, borderRadius: theme.radii.panel, backgroundColor: theme.colors.sf2 }}>
      <Text size={22} weight={500} mono tracking={0.08} selectable style={{ textAlign: 'center' }}>
        {code}
      </Text>
    </View>
  );
}

/**
 * Claimed: “Use your passkey here” over a session of its own to the Home box (shared with its pages once they open),
 * then Open. Answered or skipped, Open is all that is left.
 */
function ClaimedHere({
  box,
  home,
  role,
  device,
  onOpen,
}: {
  box: string;
  home: string;
  role: HomeRole;
  device: HomeDevice;
  onOpen: () => void;
}) {
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const j = words.join;
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const [held] = useState(() => {
    const record = device.own.list().find((b) => b.box === box);
    return record ? holdPhoneHome(record, () => locale.current, device) : null;
  });
  useEffect(() => () => held?.release(), [held]);
  const [asked, setAsked] = useState(true);
  const [said, setSaid] = useState<string | null>(null);
  const title =
    role === 'owner'
      ? fillWords(j.claimed, { home })
      : fillWords(j.joined, { home, role: words.roles.asWord[role] });
  return (
    <Frame title={title}>
      <Note text={said} />
      {held && asked ? (
        <PasskeyOfferHeld
          box={box}
          home={home}
          held={held}
          device={device}
          onAnswered={(text) => {
            setSaid(text);
            setAsked(false);
          }}
        />
      ) : (
        <>
          <Note text={j.findIt} />
          <Button label={fillWords(j.open, { home })} size="lg" onPress={onOpen} />
        </>
      )}
    </Frame>
  );
}

function PasskeyOfferHeld({
  box,
  home,
  held,
  device,
  onAnswered,
}: {
  box: string;
  home: string;
  held: NonNullable<ReturnType<typeof holdPhoneHome>>;
  device: HomeDevice;
  onAnswered: (said: string | null) => void;
}) {
  const state = useHomeConnectionState(held.connection);
  return (
    <HomePasskeyOffer
      here={{ box, name: home, connection: held.connection, state }}
      device={device}
      onAnswered={onAnswered}
    />
  );
}
