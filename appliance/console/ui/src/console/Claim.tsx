import type { AnyFigure } from '@whombat/avatars/figures';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { FACTS } from '../facts';
import { useT } from '../i18n/react';
import type { ClaimState, ReachLink, StartProblem } from '../lib/api';
import type { Client } from '../lib/client';
import {
  asksNewLetters,
  burrowNameSize,
  codeSize,
  countdown,
  type LinkScreen,
  lettersStayMinutes,
  liveLinkCode,
  minutesLeft,
  moreBurrows,
  noAddress,
  nowhereToType,
  type ReachNote,
  startWords,
} from '../lib/console';
import { consoleCopy, guideLabelCopy, sayCopy, wordCopy } from '../lib/copy';

import { FACT_EVERY_MS, FactRotation } from '../lib/facts';
import { Bubble, fill } from '../ui/Bubble';
import { Button } from '../ui/Button';
import { Confetti } from '../ui/Confetti';
import { Qr } from '../ui/Qr';
import { poseNow, Standing } from '../ui/Wombat';
import { WaitingHint } from '../wifi/WifiLayer';
import styles from './console.module.css';

/**
 * Starting and waiting: Dusty with his morning mug, then looking for the way out; while starting, why the first start
 * can't finish (CG-409).
 */
export function Waking({ scene, start }: { scene: 'starting' | 'waiting'; start?: StartProblem }) {
  const t = useT();
  const SAY = sayCopy(t);
  const WORD = wordCopy(t);

  const waiting = scene === 'waiting';
  if (!waiting && start) {
    return (
      <WakingScene
        figure={start.problem === 'offline' ? 'unplugged' : 'puzzled'}
        say={SAY.startProblem}
        title={WORD.startTitle}
        dots={false}
        hint={
          <>
            <p className={styles.wakingHint}>{startWords(start, t)}</p>
            <p className={styles.wakingHint}>{WORD.startRetry}</p>
          </>
        }
      />
    );
  }
  return (
    <WakingScene
      figure={waiting ? 'searching' : 'morning'}
      say={waiting ? SAY.waiting : SAY.starting}
      title={waiting ? WORD.waiting : WORD.starting}
      hint={
        waiting && (
          <WaitingHint
            className={styles.wakingHint}
            fallback={<p className={styles.wakingHint}>{WORD.waitingHint}</p>}
          />
        )
      }
    />
  );
}

/** Dusty with what he says, the screen's title and a hint under it (the title's dots: still at it). */
function WakingScene({
  figure,
  say,
  title,
  hint,
  dots = true,
}: {
  figure: AnyFigure;
  say: string;
  title: string;
  hint?: ReactNode;
  dots?: boolean;
}) {
  const t = useT();
  const GUIDE_LABEL = guideLabelCopy(t);

  return (
    <div className={styles.waking}>
      <div className={styles.wakingScene}>
        <Standing figure={figure} height={300} label={GUIDE_LABEL} />
        <Bubble tail="left" className={styles.wakingSay}>
          {say}
        </Bubble>
      </div>
      <h1 className={styles.wakingTitle}>
        {title}
        {dots && <span className={styles.dots} aria-hidden="true" />}
      </h1>
      {hint}
    </div>
  );
}

/**
 * Whombat Link in place of the claim (CG-402, CG-404): its code on the claim's sign with where to type it and a QR code
 * of that page with the code in its address, or why there is none yet. While it waits for the web address, the claim
 * in the Whombat app on this network is a quiet line under the wait (`inApp`). The text console's words.
 */
export function LinkStarting({
  screen,
  link,
  now,
  inApp,
}: {
  screen: LinkScreen;
  link: ReachLink;
  now: number;
  inApp?: { address: string; letters: string } | null;
}) {
  const t = useT();
  const SAY = sayCopy(t);
  const WORD = wordCopy(t);
  const CONSOLE = consoleCopy(t);

  if (screen === 'waiting') {
    return (
      <WakingScene
        figure="digging"
        say={SAY.linkWaiting}
        title={WORD.linkWaiting}
        hint={
          <>
            <p className={styles.wakingHint}>{WORD.linkWaitingHint}</p>
            {inApp && (
              <p className={styles.waitingInApp}>
                {fill(
                  WORD.linkWaitingInApp,
                  <strong>{inApp.address}</strong>,
                  <strong className={styles.inlineLetters}>{inApp.letters}</strong>,
                )}
              </p>
            )}
          </>
        }
      />
    );
  }
  const code = liveLinkCode(link, now);
  if (screen === 'starting' || !code) {
    return <WakingScene figure="toolbox" say={SAY.linkStarting} title={WORD.linkStarting} />;
  }
  return (
    <div className={styles.claim}>
      <OpenHead
        title={WORD.linkTitle}
        line={fill(WORD.linkOpen, <strong>{link.url}</strong>)}
        qr={link.qr}
        url={link.url}
      />
      <Sign
        text={code}
        size={codeSize(code.length)}
        label={`${CONSOLE.linkCode}: ${[...code].join(' ')}`}
        say={SAY.link}
        className={styles.linkSign}
      />
      <p className={styles.linkConfirm}>{WORD.linkConfirm}</p>
      {link.expiresAt && (
        <p className={styles.claimRotates}>{WORD.linkRotates(minutesLeft(link.expiresAt, now))}</p>
      )}
    </div>
  );
}

/**
 * A claim or Link screen's title and the line that says where to go, with a QR code of that address beside them when
 * there is one: a phone opens it without typing. The letters are never in it; they are typed.
 */
function OpenHead({
  title,
  line,
  qr,
  url,
}: {
  title: ReactNode;
  line: ReactNode;
  qr?: string[];
  url: string;
}) {
  if (!qr || qr.length === 0) {
    return (
      <>
        <h1 className={styles.claimTitle}>{title}</h1>
        <p className={styles.claimOpen}>{line}</p>
      </>
    );
  }
  return (
    <div className={styles.openHead}>
      <div className={styles.openHeadText}>
        <h1 className={styles.claimTitle}>{title}</h1>
        <p className={styles.claimOpen}>{line}</p>
      </div>
      <ScanQr rows={qr} size={132} url={url} />
    </div>
  );
}

/** A QR code with what to do with it under it. */
function ScanQr({ rows, size, url }: { rows: string[]; size: number; url: string }) {
  const t = useT();
  const CONSOLE = consoleCopy(t);

  return (
    <figure className={styles.scan}>
      <Qr rows={rows} size={size} label={CONSOLE.qr(url)} />
      <figcaption className={styles.scanCaption}>{CONSOLE.scan}</figcaption>
    </figure>
  );
}

/** The sign beside Dusty, readable across a room: he shows it, or sits out a break beside it. */
function Sign({
  text,
  size,
  label,
  say,
  wait = false,
  className = '',
}: {
  text: string;
  size: number;
  label: string;
  say: string;
  wait?: boolean;
  className?: string;
}) {
  const t = useT();
  const GUIDE_LABEL = guideLabelCopy(t);

  return (
    <div className={`${styles.signScene} ${className}`}>
      <Standing
        figure={wait ? 'resting' : 'presenting'}
        height={250}
        label={GUIDE_LABEL}
        className={styles.signLeft}
      >
        <Bubble tail="bottom-left" className={styles.signSay}>
          {say}
        </Bubble>
      </Standing>
      <div className={styles.sign}>
        <div className={styles.board}>
          <span className="visually-hidden">{label}</span>
          <span
            className={`${styles.code} ${wait ? styles.wait : ''}`}
            style={{ fontSize: size }}
            aria-hidden="true"
          >
            {text}
          </span>
        </div>
        <span className={styles.post} />
        <span className={styles.post} />
      </div>
    </div>
  );
}

/**
 * What Tailscale needs and Link's grace or end, above every claim screen (CG-404), in the text console's words and
 * order. The sign-in link is text with a QR code of it beside, never a link; Tailscale's note is numbered when the claim
 * under it is the second step.
 */
export function ReachNotes({ notes }: { notes: ReachNote[] }) {
  const t = useT();
  const CONSOLE = consoleCopy(t);
  const WORD = wordCopy(t);

  if (notes.length === 0) return null;
  return (
    <ul className={styles.notes} aria-label={CONSOLE.notes}>
      {notes.map((n) => {
        const step =
          (n.kind === 'tailscaleLogin' || n.kind === 'tailscaleHttps') && n.first ? WORD.stepOne : '';
        const qr = n.kind === 'tailscaleLogin' && n.qr.length > 0 ? n : null;
        const words =
          n.kind === 'tailscaleLogin'
            ? fill(WORD.tailscaleLogin, <strong className={styles.noteUrl}>{n.url}</strong>)
            : n.kind === 'tailscaleHttps'
              ? WORD.tailscaleHttps
              : n.kind === 'linkGrace'
                ? WORD.linkGrace(n.day)
                : WORD.linkEnded;
        return (
          <li key={n.kind} className={`${styles.note} ${qr ? styles.noteWithQr : ''}`}>
            <span>
              {step && <strong className={styles.step}>{step}</strong>}
              {words}
            </span>
            {qr && <ScanQr rows={qr.qr} size={112} url={qr.url} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The claim code on a sign Dusty holds up, readable across a room, under the claim link with
 * its QR code (never the letters). In backoff the sign shows the wait instead.
 */
export function Claimable({
  claim,
  backoff,
  now,
  line = 'claimNoAddress',
  client,
  refresh,
}: {
  claim: ClaimState;
  backoff: boolean;
  now: number;
  /** The line without an address (noAddressLine): Tailscale's steps while it asks for them. */
  line?: 'claimAfterTailscale' | 'claimAfterHttps' | 'claimNoAddress';
  /** For New letters; without it the screen only shows. */
  client?: Client;
  refresh?: () => void;
}) {
  const t = useT();
  const WORD = wordCopy(t);
  const GUIDE_LABEL = guideLabelCopy(t);
  const CONSOLE = consoleCopy(t);
  const SAY = sayCopy(t);

  if (!backoff && nowhereToType(claim)) {
    // No address a person can open yet (plain HTTP serves no page) and none for the app: no code, as there is nowhere
    // to type it.
    return (
      <div className={styles.claim}>
        <h1 className={styles.claimTitle}>
          <ClaimTitle claim={claim} />
        </h1>
        <p className={styles.claimOpen}>{WORD[line]}</p>
        {claim.ipv6Only && <p className={styles.claimOpen}>{WORD.claimIpv4}</p>}
        <Standing figure="searching" height={220} label={GUIDE_LABEL} />
      </div>
    );
  }
  const text = backoff ? countdown(claim.retryAt, now) : claim.code;
  const size = backoff ? 150 : codeSize(claim.code.length);
  const stay = lettersStayMinutes(claim, now);
  // A browser has the claim link open: only where to type the letters. The link, its QR code and the other way in
  // would send the person elsewhere (a phone that scans the code takes the claim away from the computer that linked).
  const pageOpen = !backoff && claim.pageOpen === true;
  return (
    <div className={styles.claim}>
      {backoff ? (
        <h1 className={styles.claimTitle}>{WORD.backoff(minutesLeft(claim.retryAt, now))}</h1>
      ) : pageOpen ? (
        <h1 className={styles.claimTitle}>{WORD.claimPageOpen}</h1>
      ) : (
        <OpenHead
          title={<ClaimTitle claim={claim} />}
          line={
            claim.inApp && noAddress(claim)
              ? fill(claim.second ? WORD.claimInAppNow : WORD.claimInApp, <strong>{claim.inApp}</strong>)
              : fill(
                  claim.onTailnet ? WORD.claimOpenTailnet : WORD.claimOpen,
                  <strong>{claim.claimUrl}</strong>,
                )
          }
          qr={claim.qr}
          url={claim.claimUrl}
        />
      )}
      <Sign
        text={text}
        size={size}
        label={backoff ? `${CONSOLE.retryIn} ${text}` : `${CONSOLE.claimCode}: ${[...text].join(' ')}`}
        say={backoff ? SAY.backoff : SAY.claimable}
        wait={backoff}
      />
      {!backoff && (
        <p className={styles.claimRotates}>{stay === null ? WORD.claimRotates : WORD.claimStays(stay)}</p>
      )}
      {claim.newLetters && client && <NewLetters client={client} refresh={refresh} />}
      {!backoff && !pageOpen && <ClaimElse claim={claim} />}
    </div>
  );
}

/** “Claim this Whombat”, as the second step after Tailscale's when the note above is the first. */
function ClaimTitle({ claim }: { claim: ClaimState }) {
  const t = useT();
  const WORD = wordCopy(t);

  return (
    <>
      {claim.second && <span className={styles.step}>{WORD.stepTwo}</span>}
      {WORD.claimTitle}
    </>
  );
}

/**
 * The other way in, last and quiet under the letters: the claim link above is on the internet, where others can keep
 * it busy, so the screen also names one they can't reach. The text console's words.
 */
function ClaimElse({ claim }: { claim: ClaimState }) {
  const t = useT();
  const WORD = wordCopy(t);

  if (noAddress(claim)) return null;
  if (claim.fallbackTailnet)
    return (
      <p className={styles.claimElse}>
        {fill(WORD.claimElseTailnet, <strong>{claim.fallbackTailnet}</strong>)}
      </p>
    );
  if (claim.fallbackInApp)
    return (
      <p className={styles.claimElse}>{fill(WORD.claimElseInApp, <strong>{claim.fallbackInApp}</strong>)}</p>
    );
  return null;
}

/**
 * New letters (Whombat whombat-link.md): the person at the box asks for fresh letters that stay for a while, for when
 * others on the network used up the tries. A button for a finger or a mouse, and the N key as on the text console.
 */
function NewLetters({ client, refresh }: { client: Client; refresh?: (() => void) | undefined }) {
  const t = useT();
  const CONSOLE = consoleCopy(t);

  const [busy, setBusy] = useState(false);
  const asking = useRef(false);
  const ask = useRef(() => {});
  ask.current = () => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    // The runtime writes the new letters to its state; the next read shows them. A refusal leaves the screen as it is.
    void client
      .post('/api/claim/letters', {})
      .catch(() => null)
      .then(() => {
        asking.current = false;
        setBusy(false);
        refresh?.();
      });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (asksNewLetters(e)) ask.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Button
      kind="secondary"
      className={styles.newLetters}
      disabled={busy}
      aria-keyshortcuts={CONSOLE.newLettersKey}
      onClick={() => ask.current()}
    >
      {CONSOLE.newLetters}
      {/* The key that does the same; a screen reader hears it from aria-keyshortcuts. */}
      <span className={styles.newLettersKey} aria-hidden="true">
        {CONSOLE.newLettersKey}
      </span>
    </Button>
  );
}

/** The fact that changes every minute with a fade; shuffled per start, no repeat until all were shown. */
function useFact(): { index: number; visible: boolean } {
  const rotation = useRef<FactRotation | null>(null);
  if (!rotation.current) rotation.current = new FactRotation(FACTS.length);
  const [index, setIndex] = useState(() => rotation.current?.next() ?? -1);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    let swap: ReturnType<typeof setTimeout> | undefined;
    const t = setInterval(() => {
      setVisible(false);
      swap = setTimeout(() => {
        setIndex(rotation.current?.next() ?? -1);
        setVisible(true);
      }, 700);
    }, FACT_EVERY_MS);
    return () => {
      clearInterval(t);
      clearTimeout(swap);
    };
  }, []);
  return { index, visible };
}

/**
 * Claimed: the burrow's name, the app's address, a wombat fact, and Dusty in the time of day's pose (the screen stays
 * up for days, as an empty new chat does in the apps). With a note above it
 * (Link's grace or end, Tailscale, CG-404) the fact makes room for the note.
 */
export function Claimed({ claim, noted = false }: { claim: ClaimState; noted?: boolean }) {
  const t = useT();
  const WORD = wordCopy(t);
  const CONSOLE = consoleCopy(t);

  const { index, visible } = useFact();
  const fact = FACTS[index];
  const name = claim.burrows?.first ?? null;
  const more = claim.burrows ? moreBurrows(claim.burrows.more, t) : null;
  return (
    <div className={styles.claimed}>
      <div className={styles.claimedText}>
        {name ? (
          <>
            <p className={styles.setUp}>{WORD.claimed}</p>
            <h1 className={styles.burrowName} style={{ fontSize: burrowNameSize(name) }}>
              {name}
            </h1>
            {more && <p className={styles.more}>{more}</p>}
          </>
        ) : (
          <h1 className={styles.burrowName} style={{ fontSize: 64 }}>
            {WORD.claimed}
          </h1>
        )}
        <p className={styles.openApp}>{claim.appUrl ? WORD.claimedOpen(claim.appUrl) : WORD.claimedApp}</p>
      </div>
      {fact && !noted && (
        <figure className={styles.fact} style={{ opacity: visible ? 1 : 0 }} aria-live="polite">
          <figcaption className={styles.factKicker}>{CONSOLE.factKicker}</figcaption>
          <blockquote className={styles.factText}>{t(fact.key)}</blockquote>
        </figure>
      )}
      <div className={styles.family} aria-hidden="true">
        <Standing figure={poseNow(Date.now())} height={170} />
      </div>
    </div>
  );
}

/** The moment of the claim: confetti and Dusty cheering, a few seconds. */
export function Celebration({ claim }: { claim: ClaimState }) {
  const t = useT();
  const SAY = sayCopy(t);
  const GUIDE_LABEL = guideLabelCopy(t);
  const CONSOLE = consoleCopy(t);

  return (
    <div className={styles.celebration} role="status">
      <Confetti />
      <div className={styles.celebrationScene}>
        <Bubble tail="bottom-left" className={styles.celebrationSay}>
          {SAY.celebrate}
        </Bubble>
        <Standing figure="cheering" height={300} label={GUIDE_LABEL} />
      </div>
      <h1 className={styles.celebrationTitle}>{CONSOLE.claimed}</h1>
      {claim.burrows && <p className={styles.celebrationName}>{claim.burrows.first}</p>}
    </div>
  );
}
