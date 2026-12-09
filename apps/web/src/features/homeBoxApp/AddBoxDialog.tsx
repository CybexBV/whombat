/**
 * Add a box (docs/decisions/home.md): a Whombat or a Whombat Home. A Whombat Home is joined by this browser itself,
 * through one of the person's Whombats on the home network: it looks for Home boxes showing letters there, the person
 * types the six letters on the Home box's screen and their name, and either owns it (the first to prove the letters) or
 * waits for the owner's yes, reading out the code the owner sees in People. Someone already on a Home box uses an
 * owner's invite link instead: through a Whombat that sees the Home box on its network, else, when the invite carries
 * the Home box's own address, straight there from anywhere, naming the chosen Whombat (at the office, say) as the new
 * link. Closing stops waiting here; the join keeps waiting on the Home box. A person with no Whombat here claims their
 * Home box with the phone app on the home network (a browser can't reach it there), so the dialog says how, and an
 * invite still works straight at the Home box's own address.
 */

import { QueryClientProvider } from '@tanstack/react-query';
import { WhombatLogo } from '@whombat/brand/logo';
import { homeLettersInput, homeLettersReady, homeSince, PAIR_LETTERS_LENGTH } from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  type BoxHandle,
  fillWords,
  type HomeConnection,
  type HomeInvite,
  type HomeRole,
  homeAppErrorText,
  homeBoxAppWords,
  type InviteThroughOutcome,
  type OwnHomeBox,
  ownLinkHostOf,
  type PairLetters,
  readHomeInviteLink,
} from '@whombat/client/home-box-app';
import {
  useHomeBoxQueryClient,
  useHomeConnectionState,
  useHomePasskeySetup,
} from '@whombat/client/home-box-app/react';
import { personalPasskeyWords } from '@whombat/client/managed';
import { fingerprint } from '@whombat/secure-channel';
import { Check, ChevronRight, Download, House, Smartphone } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button, ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { browserLabel } from '../../managed/keys';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import { PERSONAL_LIST } from '../../managed/personalPasskey';
import hb from '../homeBox/HomeBox.module.css';
import { MOBILE_TEXT } from '../mobile/copy';
import { WhombatMark } from '../unified/WhombatMark';
import a from './AddBoxDialog.module.css';
import { useHomeAppApi, useHomeBoxEntries, useHomeHub, useOpenHomeBox } from './context';
import { useHomeMigrateJoined } from './HomeMigrateParts';
import type { FoundHomeBox, HomeBoxHub, HomeBoxWhombat } from './hub';
import { PendingCode, useOwnLinkSwitch } from './OwnLinkParts';
import { pageHomePasskeyRpId } from './passkey';

type Words = ReturnType<typeof homeBoxAppWords>;
type Step = 'choose' | 'home' | 'invite';

/** `NHZRP 4ZBFM 2NR2L`: the part of a key's fingerprint people compare. */
function shortKey(fp: string): string {
  return fp.split('-').slice(0, 3).join(' ');
}

/** How a Home box names itself on the network: the first eight characters of its key's fingerprint, lowercase. */
function handleOf(box: string): string | null {
  try {
    return fingerprint(box).replace(/-/g, '').slice(0, 8).toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The person's Whombats that can carry a join now: online and speaking Home API 2, theirs first (only a Whombat they
 * own becomes their link; any other only carries the letters).
 */
function carriers(hub: HomeBoxHub | null): { ready: HomeBoxWhombat[]; old: HomeBoxWhombat[] } {
  const all = hub?.whombats() ?? [];
  const ready = all.filter((w) => w.online && w.speaksHome);
  return {
    ready: [...ready.filter((w) => w.owner), ...ready.filter((w) => !w.owner)],
    old: all.filter((w) => w.online && !w.speaksHome),
  };
}

export function AddBoxDialog({
  open,
  onClose,
  onAddWhombat,
  start = 'choose',
  device,
  invite: given,
}: {
  open: boolean;
  onClose: () => void;
  /** Add a Whombat instead; without it, only a Whombat Home is offered. */
  onAddWhombat?: () => void;
  start?: Step;
  /** The Whombat to look through first (Settings → This Whombat). */
  device?: string;
  /** An invite link opened here (`/home/join#…`): the invite step uses it at once. */
  invite?: string;
}) {
  const hub = useHomeHub();
  // The Whombats' list changes with the hub.
  useHomeBoxEntries(hub);
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const [step, setStep] = useState<Step>(start);
  const abort = useRef<AbortController | null>(null);

  // Each opening starts again where it was asked to.
  useEffect(() => {
    if (open) setStep(start);
  }, [open, start]);
  // Closing stops waiting here; the Home box keeps the join waiting for the owner.
  useEffect(() => {
    if (!open) abort.current?.abort();
    return () => abort.current?.abort();
  }, [open]);

  const close = () => {
    abort.current?.abort();
    onClose();
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : close())}
      padded={false}
      className={hb.dialog}
    >
      {step === 'choose' ? (
        <Choose
          w={words}
          onWhombat={
            onAddWhombat
              ? () => {
                  onAddWhombat();
                  onClose();
                }
              : null
          }
          onHome={() => setStep('home')}
          onClose={close}
        />
      ) : (
        <Join
          key={step}
          hub={hub}
          w={words}
          invite={step === 'invite'}
          given={step === 'invite' ? (given ?? null) : null}
          device={device ?? null}
          abort={abort}
          onInvite={() => setStep('invite')}
          onClose={close}
          onDone={onClose}
        />
      )}
    </Modal>
  );
}

function Choose({
  w,
  onWhombat,
  onHome,
  onClose,
}: {
  w: Words;
  onWhombat: (() => void) | null;
  onHome: () => void;
  onClose: () => void;
}) {
  return (
    <div data-add-box="choose">
      <ModalTitle className={hb.dialogTitle}>{w.addBox.title}</ModalTitle>
      <p className={hb.dialogText}>{w.addBox.lead}</p>
      <div className={a.choices}>
        {onWhombat ? (
          <button type="button" className={a.choice} onClick={onWhombat} data-add-box-choice="whombat">
            <span className={a.choiceIcon} aria-hidden="true">
              <WhombatLogo height={21} />
            </span>
            <span className={a.choiceText}>
              <span className={a.choiceTitle}>{w.addBox.whombat}</span>
              <span className={a.choiceLine}>{w.addBox.whombatLine}</span>
            </span>
            <Icon icon={ChevronRight} size={18} className={a.choiceGo} />
          </button>
        ) : null}
        <button type="button" className={a.choice} onClick={onHome} data-add-box-choice="home">
          <span className={cx(a.choiceIcon, a.choiceHome)} aria-hidden="true">
            <Icon icon={House} size={20} />
          </span>
          <span className={a.choiceText}>
            <span className={a.choiceTitle}>{w.addBox.home}</span>
            <span className={a.choiceLine}>{w.addBox.homeLine}</span>
          </span>
          <Icon icon={ChevronRight} size={18} className={a.choiceGo} />
        </button>
      </div>
      <div className={hb.dialogButtons}>
        <Button size="lg" onClick={onClose}>
          {w.addBox.cancel}
        </Button>
      </div>
    </div>
  );
}

/** Joining by the letters (or, with `invite`, by an invite link), through one of the person's Whombats. */
function Join({
  hub,
  w,
  invite,
  given,
  device: preferred,
  abort,
  onInvite,
  onClose,
  onDone,
}: {
  hub: HomeBoxHub | null;
  w: Words;
  invite: boolean;
  /** An invite link to use at once. */
  given: string | null;
  device: string | null;
  abort: RefObject<AbortController | null>;
  onInvite: () => void;
  onClose: () => void;
  /** It's added: the dialog closes without stopping anything. */
  onDone: () => void;
}) {
  const { tag } = useWebI18n();
  const o = { locale: tag };
  const j = w.join;
  const toast = useToast();
  const openHomeBox = useOpenHomeBox();
  const id = useId();
  const { ready: whombats, old } = carriers(hub);
  const [device, setDevice] = useState<string | null>(null);
  const via =
    whombats.find((x) => x.device === device) ??
    whombats.find((x) => x.device === preferred) ??
    whombats[0] ??
    null;

  const [found, setFound] = useState<FoundHomeBox[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [lookProblem, setLookProblem] = useState<string | null>(null);
  const [look, setLook] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  const [letters, setLetters] = useState('');
  const [name, setName] = useState('');
  const [link, setLink] = useState(given ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ letters: boolean; text: string } | null>(null);
  const [waiting, setWaiting] = useState<{ until: string; code: string; home: string } | null>(null);
  const [joined, setJoined] = useState<{ box: string; home: string; role: HomeRole } | null>(null);
  const lettersInput = useRef<HTMLInputElement>(null);

  // Cancel any in-flight join or invite request if this step unmounts.
  useEffect(() => () => abort.current?.abort(), [abort]);

  // Look for Home boxes showing letters on the chosen Whombat's network, at once and on Look again.
  const viaDevice = via?.device ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `look` asks again
  useEffect(() => {
    if (!hub || !viaDevice || invite) return;
    let stale = false;
    setLooking(true);
    setLookProblem(null);
    setFound(null);
    setChosen(null);
    hub.find(viaDevice).then(
      (boxes) => {
        if (stale) return;
        setFound(boxes);
        setLooking(false);
      },
      (error: unknown) => {
        if (stale) return;
        setFound([]);
        setLookProblem(homeAppErrorText(error, o));
        setLooking(false);
      },
    );
    return () => {
      stale = true;
    };
  }, [hub, viaDevice, invite, look]);

  // An invite may go straight to the Home box's own address, so it needs no Whombat that sees the Home box.
  const noWhombat = (hub?.whombats().length ?? 0) === 0;
  // With no Whombat here, the letters go from the phone app on the home network.
  if (hub && !via && !invite && noWhombat) return <UsePhone w={w} onInvite={onInvite} onClose={onClose} />;
  if (!hub || (!via && !invite)) {
    const line = old[0] ? fillWords(j.oldWhombat, { whombat: old[0].name }) : j.needsWhombat;
    return (
      <div data-add-box="home">
        <ModalTitle className={hb.dialogTitle}>{invite ? j.inviteTitle : j.title}</ModalTitle>
        <p className={a.notice} role="status" data-add-box-no-whombat="">
          {line}
        </p>
        <div className={hb.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {j.close}
          </Button>
        </div>
      </div>
    );
  }

  // A Home box added: kept in this browser's list (with its own address when an invite gave one, to reach it straight
  // there), the Whombats asked again, and opened.
  const remember = (box: string, home: string, handle: string, host: string | null = null) => {
    const fp = fingerprint(box);
    const entry: OwnHomeBox = {
      box,
      fingerprint: fp,
      name: home || shortKey(fp),
      handle,
      address: null,
      ownLink: host !== null,
      host,
      joined: new Date().toISOString(),
    };
    hub.remember(entry);
  };

  if (joined)
    return (
      <Joined
        hub={hub}
        joined={joined}
        w={w}
        onOpen={(rest) => {
          openHomeBox(joined.box, rest);
          onDone();
        }}
        onDone={onDone}
      />
    );

  if (waiting) {
    return (
      <div data-add-box="waiting">
        <ModalTitle className={hb.dialogTitle}>{j.waitingTitle}</ModalTitle>
        <p className={hb.dialogText}>{j.waitingLine}</p>
        <p className={a.waitCode} data-add-box-code="">
          {waiting.code}
        </p>
        <p className={cx(hb.dialogText, a.waitUntil)}>
          {fillWords(j.waitingUntil, { time: homeSince(waiting.until, o) })} {j.waitingLeave}
        </p>
        {problem ? (
          <p className={hb.problem} role="alert">
            {problem.text}
          </p>
        ) : null}
        <div className={hb.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {j.close}
          </Button>
        </div>
      </div>
    );
  }

  const whombatPicker = !via ? null : whombats.length > 1 ? (
    <div className={cx(hb.field, a.block)}>
      <label className={a.label} htmlFor={`${id}-via`}>
        {j.through}
      </label>
      <select
        id={`${id}-via`}
        className={a.select}
        value={via.device}
        onChange={(e) => setDevice(e.target.value)}
        aria-describedby={`${id}-via-line`}
      >
        {whombats.map((x) => (
          <option key={x.device} value={x.device}>
            {x.name}
          </option>
        ))}
      </select>
      <span className={hb.fieldHint} id={`${id}-via-line`}>
        {fillWords(j.throughLine, { whombat: via.name })}
      </span>
    </div>
  ) : (
    <p className={hb.dialogNote}>{fillWords(j.throughLine, { whombat: via.name })}</p>
  );

  if (invite) {
    const sendInvite = async (event?: FormEvent) => {
      event?.preventDefault();
      if (busy) return;
      const read = readHomeInviteLink(link);
      const handle = read ? handleOf(read.box) : null;
      if (!read || !handle) {
        setProblem({ letters: false, text: j.inviteBad });
        return;
      }
      abort.current?.abort();
      const stop = new AbortController();
      abort.current = stop;
      setBusy(true);
      setProblem(null);
      try {
        const host = ownLinkHostOf(read.host);
        // At home a Whombat that sees the Home box carries the invite; away, it goes straight to the Home box's own
        // address, and the chosen Whombat (only one the person owns) becomes their link over the Home box's own Link.
        const through = via
          ? await findInvited(hub, [via, ...whombats.filter((x) => x !== via)], handle, stop.signal)
          : null;
        if (stop.signal.aborted) return;
        let out: InviteThroughOutcome;
        if (through)
          out = await hub.invite({
            device: through,
            handle: handle as BoxHandle,
            invite: read as HomeInvite,
          });
        else if (host)
          out = await hub.inviteDirect({ invite: read as HomeInvite, device: via?.device ?? null });
        else {
          const text = noWhombat ? w.standalone.web.inviteNoRoute : j.inviteNoRoute;
          if (!stop.signal.aborted) setProblem({ letters: false, text });
          return;
        }
        if (out.ok) {
          const home = out.linked?.state === 'linked' ? out.linked.name : '';
          remember(out.box, home, handle, host);
          hub.refresh();
          if (stop.signal.aborted) return;
          toast.show(fillWords(j.inviteDone, { home: home || shortKey(fingerprint(out.box)) }));
          openHomeBox(out.box);
          onDone();
          return;
        }
        if (stop.signal.aborted) return;
        setProblem({ letters: false, text: homeAppErrorText(new HomeBoxV2Error(out.error), o) });
      } catch (error) {
        if (!stop.signal.aborted) setProblem({ letters: false, text: homeAppErrorText(error, o) });
      } finally {
        setBusy(false);
      }
    };
    return (
      <form onSubmit={sendInvite} noValidate className={a.form} data-add-box="invite">
        {given ? <SendOnce send={sendInvite} /> : null}
        <ModalTitle className={hb.dialogTitle}>{j.inviteTitle}</ModalTitle>
        <p className={hb.dialogText}>{j.inviteLead}</p>
        <div className={cx(hb.field, a.block)}>
          <label className={hb.fieldLabel} htmlFor={`${id}-link`}>
            {j.inviteLink}
          </label>
          <Input
            id={`${id}-link`}
            value={link}
            onChange={(e) => {
              setLink(e.target.value);
              if (problem) setProblem(null);
            }}
            invalid={problem !== null}
            aria-describedby={problem ? `${id}-problem` : undefined}
            autoComplete="off"
            spellCheck={false}
            data-add-box-invite-link=""
          />
        </div>
        {whombatPicker}
        {problem ? (
          <p className={hb.problem} id={`${id}-problem`} role="alert">
            {problem.text}
          </p>
        ) : null}
        <div className={hb.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {j.cancel}
          </Button>
          <Button size="lg" variant="primary" type="submit" disabled={busy || link.trim() === ''}>
            {busy ? j.busy : j.inviteSubmit}
          </Button>
        </div>
      </form>
    );
  }

  // The letters always go through a Whombat on the home network (the gate above keeps one here).
  if (!via) return null;
  const boxes = found ?? [];
  const handle = chosen ?? (boxes.length === 1 ? (boxes[0]?.box ?? null) : null);
  const ready = homeLettersReady(letters);
  const named = name.trim();
  const noneFound = found !== null && boxes.length === 0;

  const join = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || !handle || !named || busy) return;
    abort.current?.abort();
    const stop = new AbortController();
    abort.current = stop;
    setBusy(true);
    setProblem(null);
    try {
      const out = await hub.join({
        device: via.device,
        handle: handle as BoxHandle,
        letters: ready as PairLetters,
        name: named,
        signal: stop.signal,
        onWaiting: (wait) => {
          if (!stop.signal.aborted) setWaiting(wait);
        },
      });
      // Closed meanwhile: what the Home box said still counts, but nothing here shows it any more.
      const gone = stop.signal.aborted;
      if (out.ok === true) {
        remember(out.box, out.home, handle);
        hub.refresh();
        if (gone) return;
        setJoined({ box: out.box, home: out.home, role: out.role });
        return;
      }
      if (out.ok === 'waiting') {
        // A Whombat of the person's that they named as their link lists it as waiting by itself; through anyone else's,
        // this browser keeps it, so it shows up once the owner says yes.
        if (!(via.owner && via.key)) remember(out.box, out.home, handle);
        hub.refresh();
        if (gone) return;
        const code = await hub.joinCode();
        if (stop.signal.aborted) return;
        setWaiting((was) => was ?? { until: out.until, code, home: out.home });
        return;
      }
      if (gone) return;
      const code = out.error.code;
      // New letters on the Home box: the old ones go; a Home box gone from the network is looked for again.
      if (code === 'wrong_letters' || code === 'too_many_tries') {
        setLetters('');
        lettersInput.current?.focus();
      }
      if (code === 'no_box_waiting') setLook((n) => n + 1);
      setProblem({
        letters: code === 'wrong_letters' || code === 'too_many_tries',
        text: homeAppErrorText(new HomeBoxV2Error(out.error), o),
      });
    } catch (error) {
      if (!stop.signal.aborted) setProblem({ letters: false, text: homeAppErrorText(error, o) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={join} noValidate className={a.form} data-add-box="home">
      <ModalTitle className={hb.dialogTitle}>{j.title}</ModalTitle>
      {whombatPicker}
      {looking ? (
        <p className={hb.dialogStatus} role="status">
          {j.looking}
        </p>
      ) : null}
      {noneFound ? (
        <div className={cx(hb.none, a.block)} role="alert">
          <span>{lookProblem ?? fillWords(j.none, { whombat: via.name })}</span>
          <Button size="sm" onClick={() => setLook((n) => n + 1)} data-add-box-look="">
            {j.lookAgain}
          </Button>
        </div>
      ) : boxes.length > 1 ? (
        <fieldset className={hb.which}>
          <legend className={hb.dialogStatus}>{j.which}</legend>
          {boxes.map((b) => (
            <label key={b.box} className={hb.whichRow}>
              <input
                type="radio"
                name={`${id}-box`}
                value={b.box}
                checked={handle === b.box}
                onChange={() => setChosen(b.box)}
              />
              {fillWords(j.boxAt, { address: b.address })} · {b.claimed ? j.hasOwner : j.isNew}
            </label>
          ))}
        </fieldset>
      ) : boxes[0] ? (
        <div className={a.found} data-add-box-found="">
          <WhombatMark name={j.title} home />
          <span className={a.foundText}>
            <b>{fillWords(j.boxAt, { address: boxes[0].address })}</b>
            <small>{boxes[0].claimed ? j.hasOwner : j.isNew}</small>
          </span>
        </div>
      ) : null}
      <div className={cx(hb.field, a.block)}>
        <label className={a.label} htmlFor={`${id}-letters`}>
          {j.letters}
        </label>
        <HomeLetters
          id={`${id}-letters`}
          inputRef={lettersInput}
          value={letters}
          onChange={(v) => {
            setLetters(v);
            if (problem?.letters) setProblem(null);
          }}
          invalid={problem?.letters === true}
          describedBy={problem ? `${id}-problem` : undefined}
        />
      </div>
      <div className={cx(hb.field, a.block)}>
        <label className={a.label} htmlFor={`${id}-name`}>
          {j.yourName}
        </label>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={80}
          autoComplete="name"
          onChange={(e) => setName(e.target.value)}
          aria-describedby={`${id}-name-hint`}
          data-add-box-name=""
        />
        <span className={hb.fieldHint} id={`${id}-name-hint`}>
          {j.yourNameHint}
        </span>
      </div>
      {problem ? (
        <p className={hb.problem} id={`${id}-problem`} role="alert">
          {problem.text}
        </p>
      ) : null}
      <p className={cx(a.notice, a.note)}>{fillWords(j.note, { whombat: via.name })}</p>
      <div className={hb.dialogButtons}>
        <button type="button" className={a.textButton} onClick={onInvite} data-add-box-invite="">
          {j.invite}
        </button>
        <Button size="lg" className={a.button} onClick={onClose}>
          {j.cancel}
        </Button>
        <Button
          size="lg"
          variant="primary"
          className={a.button}
          type="submit"
          disabled={!ready || !handle || !named || busy}
        >
          {busy ? j.busy : j.submit}
        </Button>
      </div>
    </form>
  );
}

/**
 * A Home box added. First, where the browser has passkeys, “Use your passkey here”: the person's own passkey (the one
 * that opens their Whombats) opens this Home box too, so their other phones and browsers get in with one touch; “Not
 * now” skips it. Then its owner is offered its own Link at once: on, they reach it from outside the home and on
 * app.whombat.com without any Whombat. Turning it on goes over this browser's own session with the Home box; while
 * the Link waits to be added to their Whombat account, its code shows with the account's Link page. “Not now” leaves it
 * off: its Settings have the switch. An owner or admin whose Whombat reaches a Home Assistant that works reads so, and
 * Open goes into the move from it.
 */
function Joined({
  hub,
  joined,
  w,
  onOpen,
  onDone,
}: {
  hub: HomeBoxHub;
  joined: { box: string; home: string; role: HomeRole };
  w: Words;
  /** Opens the Home box, at `rest` within it (the move from Home Assistant when one is offered). */
  onOpen: (rest: string) => void;
  onDone: () => void;
}) {
  const j = w.join;
  const owner = joined.role === 'owner';
  const move = useHomeMigrateJoined(hub, joined);
  const [passkey, setPasskey] = useState<'ask' | 'past'>(() => (webAuthnExists() ? 'ask' : 'past'));
  // Asked for only when there is something to offer over it: the passkey, or the owner's own Link.
  const wanted = owner || passkey === 'ask';
  const connection = useMemo(() => (wanted ? hub.connection(joined.box) : null), [wanted, hub, joined.box]);
  const [offer, setOffer] = useState<'ask' | 'on' | 'later'>('ask');
  const [passkeyDone, setPasskeyDone] = useState<string | null>(null);
  const client = useHomeBoxQueryClient(joined.box);
  const buttons = (
    <div className={hb.dialogButtons}>
      <Button size="lg" className={a.button} onClick={onDone}>
        {j.close}
      </Button>
      <Button
        size="lg"
        variant="primary"
        className={a.button}
        onClick={() => onOpen(move.rest)}
        data-add-box-open=""
      >
        {fillWords(j.open, { home: joined.home })}
      </Button>
    </div>
  );
  return (
    <div data-add-box="done">
      <span className={a.done} aria-hidden="true">
        <Icon icon={Check} size={22} />
      </span>
      <ModalTitle className={hb.dialogTitle}>
        {owner
          ? fillWords(j.claimed, { home: joined.home })
          : fillWords(j.joined, { home: joined.home, role: w.roles.asWord[joined.role] })}
      </ModalTitle>
      <p className={hb.dialogText}>{j.findIt}</p>
      {move.line ? (
        <p className={hb.dialogText} data-add-box-ha="">
          {move.line}
        </p>
      ) : null}
      {passkeyDone ? (
        <p className={hb.dialogStatus} role="status" data-add-box-passkey-done="">
          {passkeyDone}
        </p>
      ) : null}
      {connection && passkey === 'ask' ? (
        <PasskeyOffer
          connection={connection}
          box={joined.box}
          home={joined.home}
          w={w}
          onDone={(said) => {
            setPasskeyDone(said);
            setPasskey('past');
          }}
          onLater={() => setPasskey('past')}
        />
      ) : owner && connection && offer !== 'later' ? (
        <QueryClientProvider client={client}>
          <OwnLinkOffer
            hub={hub}
            connection={connection}
            box={joined.box}
            home={joined.home}
            w={w}
            on={offer === 'on'}
            onOn={() => setOffer('on')}
            onLater={() => setOffer('later')}
            buttons={buttons}
          />
        </QueryClientProvider>
      ) : (
        buttons
      )}
    </div>
  );
}

/**
 * “Use your passkey here”, after claiming or joining a Home box: the person's own passkey first, linked with one touch;
 * when they picked none, “Make my passkey”. The list it ends with is kept in this browser, beside the Whombats'.
 */
function PasskeyOffer({
  connection,
  box,
  home,
  w,
  onDone,
  onLater,
}: {
  connection: HomeConnection;
  box: string;
  home: string;
  w: Words;
  /** It opens this Home box now: what to say about it. */
  onDone: (said: string) => void;
  onLater: () => void;
}) {
  const { tag } = useWebI18n();
  const p = w.passkey;
  const setup = personalPasskeyWords(tag).setup;
  const state = useHomeConnectionState(connection);
  const ps = useHomePasskeySetup({
    connection,
    platform: PASSKEYS,
    box,
    home,
    name: browserLabel(),
    list: PERSONAL_LIST,
    rpId: pageHomePasskeyRpId(),
    locale: tag,
    onDone: (way) => onDone(fillWords(way === 'made' ? p.made : p.linked, { home })),
  });
  const make = ps.way === 'make';
  const ready = state.phase === 'open';
  return (
    <div className={a.passkey} data-add-box-passkey={ps.way}>
      <h3 className={a.passkeyTitle}>
        <Icon name="key" size={16} />
        {p.offerTitle}
      </h3>
      <p className={hb.dialogText}>{make ? p.offerMakeLine : fillWords(p.offerLine, { home })}</p>
      {ready ? null : (
        <p className={hb.dialogStatus} role="status">
          {fillWords(w.standalone.web.linkReaching, { home })}
        </p>
      )}
      {ps.prompt ? (
        <p className={hb.dialogStatus} role="status">
          {ps.prompt}
        </p>
      ) : null}
      {ps.problem ? (
        <p className={hb.problem} role="alert">
          {ps.problem}
        </p>
      ) : null}
      <div className={hb.dialogButtons}>
        {make ? (
          <button type="button" className={a.textButton} disabled={ps.busy} onClick={ps.again}>
            {setup.again}
          </button>
        ) : null}
        <Button
          size="lg"
          className={a.button}
          disabled={ps.busy}
          onClick={onLater}
          data-add-box-passkey-later=""
        >
          {p.later}
        </Button>
        <Button
          size="lg"
          variant="primary"
          className={a.button}
          disabled={!ready || ps.busy}
          onClick={() => void ps.run()}
          data-add-box-passkey-use=""
        >
          {ps.busy ? (make ? setup.making : setup.finding) : make ? p.make : p.use}
        </Button>
      </div>
    </div>
  );
}

function OwnLinkOffer({
  hub,
  connection,
  box,
  home,
  w,
  on,
  onOn,
  onLater,
  buttons,
}: {
  hub: HomeBoxHub;
  connection: HomeConnection;
  box: string;
  home: string;
  w: Words;
  /** Turned on here. */
  on: boolean;
  onOn: () => void;
  onLater: () => void;
  /** Close and Open, once it's on. */
  buttons: ReactNode;
}) {
  const s = w.standalone.web;
  const state = useHomeConnectionState(connection);
  const app = useHomeAppApi(connection);
  const own = useOwnLinkSwitch({ app, hub, box, carried: true, enabled: on });
  const [failed, setFailed] = useState(false);
  if (on)
    return (
      <>
        <dl className={hb.rows} data-add-box-own-link="on">
          {own.lines.pending ? (
            <PendingCode box={box} pending={own.lines.pending} words={w} />
          ) : (
            <div className={hb.row}>
              <dt className={hb.rowLabel}>{w.settings.ownLink}</dt>
              <dd className={hb.rowText} aria-live="polite">
                {s.linkIsOn}
                {own.view.note ? <small className={hb.rowSmall}>{own.view.note}</small> : null}
                {own.view.finish ? <small className={hb.rowSmall}>{own.view.finish}</small> : null}
              </dd>
            </div>
          )}
        </dl>
        {buttons}
      </>
    );
  const ready = state.phase === 'open';
  const turnOn = () => {
    setFailed(false);
    own.set.mutate({ on: true }, { onSuccess: onOn, onError: () => setFailed(true) });
  };
  return (
    <div data-add-box-own-link="ask">
      <p className={hb.dialogText}>{fillWords(s.linkOffer, { home })}</p>
      {ready ? null : (
        <p className={hb.dialogStatus} role="status">
          {fillWords(s.linkReaching, { home })}
        </p>
      )}
      {failed ? (
        <p className={hb.problem} role="alert">
          {w.settings.ownLinkFailed}
        </p>
      ) : null}
      <div className={hb.dialogButtons}>
        <Button size="lg" className={a.button} onClick={onLater} data-add-box-own-link-later="">
          {s.linkLater}
        </Button>
        <Button
          size="lg"
          variant="primary"
          className={a.button}
          disabled={!ready || own.set.isPending}
          onClick={turnOn}
          data-add-box-own-link-on=""
        >
          {own.set.isPending ? s.linkTurning : s.linkOn}
        </Button>
      </div>
    </div>
  );
}

/** Uses the invite the page opened with, once, as if the person pressed Use the invite. */
function SendOnce({ send }: { send: () => Promise<void> }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void send();
  }, [send]);
  return null;
}

/**
 * Adding a Whombat Home with no Whombat here: the first time, the person claims it with the phone app on the same Wi-Fi,
 * as a browser can't reach the home network; the apps' downloads are right here, and an invite works from anywhere.
 */
function UsePhone({ w, onInvite, onClose }: { w: Words; onInvite: () => void; onClose: () => void }) {
  const s = w.standalone.web;
  return (
    <div data-add-box="home" data-add-box-no-whombat="">
      <ModalTitle className={hb.dialogTitle}>{w.join.title}</ModalTitle>
      <p className={hb.dialogText}>{s.usePhone}</p>
      <div className={a.apps}>
        <ButtonLink
          size="sm"
          href="/mobile"
          iconStart={<Icon icon={Download} size={15} />}
          data-add-box-app="android"
        >
          {s.getAndroid}
        </ButtonLink>
        <ButtonLink
          size="sm"
          href={MOBILE_TEXT.download.iphoneLink}
          target="_blank"
          rel="noopener noreferrer"
          iconStart={<Icon icon={Smartphone} size={15} />}
          data-add-box-app="iphone"
        >
          {s.getIphone}
        </ButtonLink>
      </div>
      <p className={cx(a.notice, a.note)}>{s.opensHere}</p>
      <div className={hb.dialogButtons}>
        <button type="button" className={a.textButton} onClick={onInvite} data-add-box-invite="">
          {w.join.invite}
        </button>
        <Button size="lg" onClick={onClose}>
          {w.join.close}
        </Button>
      </div>
    </div>
  );
}

/** The first of the person's Whombats that sees the invited Home box showing letters on its network. */
async function findInvited(
  hub: HomeBoxHub,
  whombats: readonly HomeBoxWhombat[],
  handle: string,
  signal: AbortSignal,
): Promise<string | null> {
  for (const whombat of whombats) {
    if (signal.aborted) return null;
    const boxes = await hub.find(whombat.device).catch(() => [] as FoundHomeBox[]);
    if (signal.aborted) return null;
    if (boxes.some((b) => b.box === handle)) return whombat.device;
  }
  return null;
}

/**
 * Six letter boxes over one real input (typing, pasting, the keyboard and a screen reader work as for any field),
 * grouped three and three as the Home box shows them (`KXQ MTR`).
 */
function HomeLetters({
  id,
  value,
  onChange,
  invalid,
  describedBy,
  inputRef,
}: {
  id: string;
  value: string;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string | undefined;
}) {
  const [focused, setFocused] = useState(false);
  const cur = Math.min(value.length, PAIR_LETTERS_LENGTH - 1);
  return (
    <div className={cx(hb.letters, invalid && hb.lettersInvalid)}>
      {Array.from({ length: PAIR_LETTERS_LENGTH }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the six boxes are places, not items
          key={i}
          className={cx(hb.letter, i === 3 && a.letterGap, focused && i === cur && hb.letterCur)}
          aria-hidden="true"
        >
          {value[i] ?? ''}
        </span>
      ))}
      <input
        id={id}
        className={hb.lettersInput}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(homeLettersInput(e.target.value))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        inputMode="text"
        maxLength={16}
        data-add-box-letters=""
      />
    </div>
  );
}
