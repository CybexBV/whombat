/**
 * Joining a shared Whombat Home via an owner's invite link (`/home/join#<box>.<code>.<host>`,
 * docs/decisions/home.md): uses the invite straight at the Home box's own Whombat Link address, remembers the Home
 * box in this browser, and offers to link or create the person's passkey before opening the Home box.
 * Adding a new Whombat Home box goes through `/add` with the box's Whombat Link code (or the phone app on the same
 * Wi-Fi for Home-network-only boxes).
 */

import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  fillWords,
  type HomeConnection,
  type HomeInvite,
  type HomeRole,
  homeAppErrorText,
  homeBoxAppWords,
  type OwnHomeBox,
  ownLinkHostOf,
  readHomeInviteLink,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState, useHomePasskeySetup } from '@whombat/client/home-box-app/react';
import { personalPasskeyWords } from '@whombat/client/managed';
import { fingerprint } from '@whombat/secure-channel';
import { Check, Download, Smartphone } from 'lucide-react';
import { type FormEvent, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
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
import a from './AddBoxDialog.module.css';
import { useHomeHub, useOpenHomeBox } from './context';
import type { HomeBoxHub } from './hub';
import { pageHomePasskeyRpId } from './passkey';

type Words = ReturnType<typeof homeBoxAppWords>;
type Step = 'home' | 'invite';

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

export function AddBoxDialog({
  open,
  onClose,
  start = 'invite',
  invite: given,
}: {
  open: boolean;
  onClose: () => void;
  start?: Step;
  /** An invite link opened here (`/home/join#…`): the invite step uses it at once. */
  invite?: string;
}) {
  const hub = useHomeHub();
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const [step, setStep] = useState<Step>(start);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) setStep(start);
  }, [open, start]);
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
      {step === 'home' ? (
        <UsePhone w={words} onInvite={() => setStep('invite')} onClose={close} />
      ) : (
        <InviteStep
          hub={hub}
          w={words}
          given={given ?? null}
          abort={abort}
          onClose={close}
          onDone={onClose}
        />
      )}
    </Modal>
  );
}

/** Redeeming an owner's invite link directly at the Home box's own address. */
function InviteStep({
  hub,
  w,
  given,
  abort,
  onClose,
  onDone,
}: {
  hub: HomeBoxHub | null;
  w: Words;
  given: string | null;
  abort: RefObject<AbortController | null>;
  onClose: () => void;
  onDone: () => void;
}) {
  const { tag } = useWebI18n();
  const o = { locale: tag };
  const j = w.join;
  const toast = useToast();
  const openHomeBox = useOpenHomeBox();
  const id = useId();
  const [link, setLink] = useState(given ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [joined, setJoined] = useState<{ box: string; home: string; role: HomeRole } | null>(null);

  useEffect(() => () => abort.current?.abort(), [abort]);

  if (!hub) {
    return (
      <div data-add-box="invite">
        <ModalTitle className={hb.dialogTitle}>{j.inviteTitle}</ModalTitle>
        <p className={a.notice} role="status">
          {w.standalone.web.inviteNoRoute}
        </p>
        <div className={hb.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {j.close}
          </Button>
        </div>
      </div>
    );
  }

  const remember = (box: string, home: string, handle: string, host: string) => {
    const fp = fingerprint(box);
    const entry: OwnHomeBox = {
      box,
      fingerprint: fp,
      name: home || shortKey(fp),
      handle,
      address: null,
      ownLink: true,
      host,
      joined: new Date().toISOString(),
    };
    hub.remember(entry);
  };

  if (joined) {
    return (
      <Joined
        hub={hub}
        joined={joined}
        w={w}
        onOpen={() => {
          openHomeBox(joined.box);
          onDone();
        }}
        onDone={onDone}
      />
    );
  }

  const sendInvite = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const read = readHomeInviteLink(link);
    const handle = read ? handleOf(read.box) : null;
    if (!read || !handle) {
      setProblem(j.inviteBad);
      return;
    }
    const host = ownLinkHostOf(read.host);
    if (!host) {
      setProblem(w.standalone.web.inviteNoRoute);
      return;
    }
    abort.current?.abort();
    const stop = new AbortController();
    abort.current = stop;
    setBusy(true);
    setProblem(null);
    try {
      const out = await hub.inviteDirect({ invite: read as HomeInvite });
      if (stop.signal.aborted) return;
      if (out.ok) {
        const home = shortKey(fingerprint(out.box));
        remember(out.box, '', handle, host);
        hub.refresh();
        if (webAuthnExists()) {
          setJoined({ box: out.box, home, role: out.role });
        } else {
          toast.show(fillWords(j.inviteDone, { home }));
          openHomeBox(out.box);
          onDone();
        }
        return;
      }
      setProblem(homeAppErrorText(new HomeBoxV2Error(out.error), o));
    } catch (error) {
      if (!stop.signal.aborted) setProblem(homeAppErrorText(error, o));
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
      {problem ? (
        <p className={hb.problem} id={`${id}-problem`} role="alert">
          {problem}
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

/** A Home box joined via invite: offers passkey setup before opening. */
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
  onOpen: () => void;
  onDone: () => void;
}) {
  const j = w.join;
  const owner = joined.role === 'owner';
  const [passkey, setPasskey] = useState<'ask' | 'past'>(() => (webAuthnExists() ? 'ask' : 'past'));
  const connection = useMemo(
    () => (passkey === 'ask' ? hub.connection(joined.box) : null),
    [passkey, hub, joined.box],
  );
  const [passkeyDone, setPasskeyDone] = useState<string | null>(null);
  const buttons = (
    <div className={hb.dialogButtons}>
      <Button size="lg" className={a.button} onClick={onDone}>
        {j.close}
      </Button>
      <Button size="lg" variant="primary" className={a.button} onClick={onOpen} data-add-box-open="">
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
      ) : (
        buttons
      )}
    </div>
  );
}

/**
 * Passkey setup after joining a Home box: defaults to creating a passkey when this browser hasn't used one yet, or
 * linking an existing passkey when it has, with a clear switch to the other option.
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
        <button
          type="button"
          className={a.textButton}
          disabled={ps.busy}
          onClick={make ? ps.again : ps.makeNew}
          data-add-box-passkey-existing=""
        >
          {make ? setup.again : setup.makeInstead}
        </button>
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

/**
 * Uses the invite the page opened with, once, as if the person pressed Use the invite. It sends after the mount settles:
 * a mount that is undone at once (React's development check does that) would abort a send started inside it.
 */
function SendOnce({ send }: { send: () => Promise<void> }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    const timer = setTimeout(() => {
      sent.current = true;
      void send();
    }, 0);
    return () => clearTimeout(timer);
  }, [send]);
  return null;
}

/**
 * Local-only Whombat Home without Whombat Link: claim it with the phone app on the same Wi-Fi,
 * or use an owner's invite link.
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
