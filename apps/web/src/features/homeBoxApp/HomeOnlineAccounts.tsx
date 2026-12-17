/**
 * The owner's online accounts in a Home box's Settings on the web (Home API 2.35, `online`, `online.set`): the
 * box-wide switch, each account with what it may do, its consent, its last failure, its reads today and its
 * appliances, and the owner's changes: switch an account on or off, renew its consent, revoke it, forget a revoked one,
 * and add one with nothing chosen for them. It only ever reads. From Home API 2.42 the owner signs an account in at
 * home, where the Home box offers its provider's sign-in (`HomeOnlineSignIn.tsx`); elsewhere, and on an older Home box,
 * the card says plainly why it can't.
 *
 * Only the owner sees the card, and the accounts only on the home network or the box's own Link; elsewhere the card
 * says why and asks nothing. Every change names the revision the owner saw: a refusal or a lost answer reads the
 * accounts again, and nothing is ever sent again by itself.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_ONLINE_BUDGET_KEYS,
  HOME_ONLINE_DAYS,
  HOME_ONLINE_EMPTY_DRAFT,
  type HomeOnlineAccountView,
  type HomeOnlineChange,
  type HomeOnlineCreate,
  type HomeOnlineDays,
  type HomeOnlineDraft,
  type HomeOnlineSignInOffer,
  type HomeOnlineSignInPlace,
  type HomeOnlineView,
  type HomeOnlineWords,
  homeOnlineAwayText,
  homeOnlineDaysText,
  homeOnlineDoneText,
  homeOnlineDraftChoice,
  homeOnlineErrorText,
  homeOnlineMissingText,
  homeOnlineRefusalText,
  homeOnlineSignInNotice,
  homeOnlineSignInOffer,
  homeOnlineSignInPlace,
  homeOnlineSignInStatusLine,
  homeOnlineSignInWords,
  homeOnlineSpoken,
  homeOnlineView,
  homeOnlineWords,
  type OnlineScope,
} from '@whombat/client/home-box-app';
import {
  type HomeOnlineChangeState,
  type HomeOnlineSignInFor,
  useHomeOnline,
  useHomeOnlineChange,
  useHomeOnlineSignIn,
} from '@whombat/client/home-box-app/react';
import {
  CircleAlert,
  CircleCheck,
  CirclePause,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Toggle } from '../../components/Toggle';
import hs from '../homeBox/Household.module.css';
import c from '../homeBox/HouseholdCameras.module.css';
import {
  Announcer,
  Button,
  Card,
  MoreButton,
  Notice,
  Row,
  Sheet,
  useAnnouncer,
  useHouseholdOptions,
} from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import x from './HomeOnlineAccounts.module.css';
import { HomeOnlineSignInSheet, homeOnlineSignInSaid } from './HomeOnlineSignIn';
import si from './HomeOnlineSignIn.module.css';

/** Whether Settings has the card: a Home box from 2.35, for its owner. */
export function homeOnlineAccountsShown(here: Pick<HomeBoxHere, 'version' | 'role'>): boolean {
  return homeOnlineSpoken(here.version) && here.role === 'owner';
}

type Open = { kind: 'add' } | { kind: 'renew' | 'revoke'; account: HomeOnlineAccountView };

/** What the last change says, once: done, refused, lost or failed. */
function changeText(s: HomeOnlineChangeState, now: number, o: HomeViewOptions) {
  switch (s.status) {
    case 'done':
      return {
        alert: false,
        text: homeOnlineDoneText(
          s.change,
          { status: 'done', revision: s.revision, account: s.account },
          now,
          o,
        ),
      };
    case 'refused':
      return { alert: true, text: homeOnlineRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: homeOnlineWords(o.locale).lost };
    case 'failed':
      return { alert: true, text: homeOnlineErrorText(s.error, o) };
    default:
      return null;
  }
}

export function HomeOnlineAccountsCard({ here }: { here: HomeBoxHere }) {
  const o = useHouseholdOptions();
  const w = useMemo(() => homeOnlineWords(o.locale), [o.locale]);
  const open = here.state.phase === 'open' ? here.state : null;
  const online = useHomeOnline(here.app, {
    version: open?.api ?? here.version,
    role: here.role,
    route: open?.route ?? null,
    connected: open !== null,
  });
  const change = useHomeOnlineChange(here.app, here.box);
  const [sheet, setSheet] = useState<Open | null>(null);
  const [signingIn, setSigningIn] = useState<HomeOnlineSignInFor | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const { said, say } = useAnnouncer();
  const page = online.data?.status === 'accounts' ? online.data : null;
  const view = useMemo(() => (page ? homeOnlineView(page, online.now, o) : null), [page, online.now, o]);
  const sw = useMemo(() => homeOnlineSignInWords(o.locale), [o.locale]);
  const version = open?.api ?? here.version;
  // A sign-in belongs to this session: the open state is a new one for each session, and a new one drops its code.
  const flow = useHomeOnlineSignIn(here.app, {
    box: here.box,
    session: open,
    version,
    role: here.role,
    route: open?.route ?? null,
    revision: view?.revision ?? null,
  });
  const asker = { version, role: here.role, route: open?.route ?? null };
  const place: HomeOnlineSignInPlace = page ? homeOnlineSignInPlace(page, asker) : 'older';
  const offers = new Map<string, HomeOnlineSignInOffer>();
  for (const r of page?.accounts ?? [])
    if (page) offers.set(r.account, homeOnlineSignInOffer(page, r, asker, online.now, o));
  const signedIn = flow.state.step === 'signed_in' ? flow.state : null;
  // What the last sign-in came to, said on the card once its sheet is closed.
  const signOutcome =
    !signingIn && flow.state.for
      ? signedIn
        ? homeOnlineSignInSaid({ kind: 'signed_in' }, flow.state.for, flow.now, o)
        : flow.state.step === 'ready'
          ? homeOnlineSignInSaid(flow.state.said, flow.state.for, flow.now, o)
          : null
      : null;
  const outcome = changeText(change.state, online.now, o);
  const st = change.state;
  // A change that went through is said once to a screen reader too; a problem is an alert of its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per outcome
  useEffect(() => {
    if (outcome && !outcome.alert) say(outcome.text);
  }, [st]);
  // Another Home box, or the accounts going out of sight: an open sheet closes with them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the box and the view matter
  useEffect(() => {
    setSheet(null);
    setSigningIn(null);
  }, [here.box, view === null]);
  // Signed in: the sheet closes, and the card says so once, to a screen reader too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per sign-in
  useEffect(() => {
    if (!signedIn || !flow.state.for) return;
    setSigningIn(null);
    const done = homeOnlineSignInSaid({ kind: 'signed_in' }, flow.state.for, flow.now, o);
    if (done) say(done.text);
  }, [signedIn]);
  const { access } = online;
  if (access.view === 'older' || access.view === 'hidden') return null;
  // Changes wait while one is sent or the accounts are read, so each names the revision as it is now.
  const busy = change.sending || online.reading || view === null;
  const send = (next: HomeOnlineChange) =>
    view ? change.send(next, view.revision) : Promise.resolve({ status: 'idle' } as const);
  const away = homeOnlineAwayText(access, o);
  return (
    // In Settings as Household settings are: in the household's own box, so its type and narrow layout apply.
    <div className={hs.root} data-home-online="">
      <Card
        title={w.title}
        data="online-accounts"
        extra={
          view && !view.full ? (
            <MoreButton buttonRef={addRef} onClick={() => setSheet({ kind: 'add' })} disabled={busy}>
              {w.act.add}
            </MoreButton>
          ) : undefined
        }
      >
        <Notice icon={ShieldCheck} data="online-lead">
          {w.lead} {w.local}
        </Notice>
        {away ? (
          <Notice
            icon={WifiOff}
            role="status"
            data={`online-away-${access.view === 'away' ? access.why : ''}`}
          >
            {away}
          </Notice>
        ) : online.data?.status === 'unreadable' ? (
          <Notice icon={CircleAlert} role="alert" data="online-unreadable">
            {w.access.unreadable}
          </Notice>
        ) : online.data?.status === 'refused' ? (
          <Notice icon={WifiOff} role="status" data="online-route">
            {w.access.route}
          </Notice>
        ) : online.error ? (
          <Notice
            icon={WifiOff}
            role="alert"
            data="online-failed"
            action={<Button onClick={online.readAgain}>{w.access.readAgain}</Button>}
          >
            {homeOnlineErrorText(online.error, o)}
          </Notice>
        ) : !view ? (
          <p className={c.status} role="status">
            {w.access.loading}
          </p>
        ) : null}
        {view ? (
          <Accounts
            view={view}
            w={w}
            busy={busy}
            outcome={sheet ? null : outcome}
            outcomeKey={change.state.status}
            sending={change.state.status === 'sending' ? change.state.change : null}
            onChange={(next) => void send(next)}
            onOpen={setSheet}
            onReadAgain={online.readAgain}
            reading={online.reading}
            place={place}
            offers={offers}
            signOutcome={signingIn ? null : signOutcome}
            onSignIn={(a, offer) => {
              change.dismiss();
              flow.dismiss();
              setSigningIn({
                account: a.account,
                provider: offer.provider,
                label: a.label,
                scopes: offer.scopes,
              });
            }}
          />
        ) : null}
        <p className={x.footer} data-online-owner-only="">
          {w.ownerOnly}
        </p>
      </Card>
      {view && sheet?.kind === 'add' ? (
        <AddSheet
          view={view}
          w={w}
          o={o}
          outcome={outcome}
          sending={change.sending}
          busy={busy}
          returnTo={addRef}
          onAdd={async (create) => {
            const done = await send({ kind: 'create', create });
            // Done, or not known: the card shows the accounts as they are now.
            if (done.status === 'done' || done.status === 'lost') setSheet(null);
          }}
          onClose={() => {
            change.dismiss();
            setSheet(null);
          }}
        />
      ) : null}
      {view && (sheet?.kind === 'renew' || sheet?.kind === 'revoke') ? (
        <AccountSheet
          kind={sheet.kind}
          account={sheet.account}
          w={w}
          o={o}
          outcome={outcome}
          busy={busy}
          onSend={async (next) => {
            const done = await send(next);
            if (done.status === 'done' || done.status === 'lost') setSheet(null);
          }}
          onClose={() => {
            change.dismiss();
            setSheet(null);
          }}
        />
      ) : null}
      {view && signingIn ? (
        <HomeOnlineSignInSheet
          account={signingIn}
          flow={flow}
          w={sw}
          o={o}
          reading={online.reading}
          onClose={() => {
            if (flow.state.step === 'ready') flow.dismiss();
            setSigningIn(null);
          }}
        />
      ) : null}
      <Announcer said={said} />
    </div>
  );
}

// An account's mark is its status, never Home Connect's logo: its maker allows that only with written consent
// (`@whombat/brand` assets/marks/SOURCES.md, “Not drawn”). The icon is decorative; the row's words say the status.
const TONE = { ok: 'sage', warn: 'amber', off: null } as const;
const MARK = { ok: CircleCheck, warn: CircleAlert, off: CirclePause } as const;

function Accounts({
  view,
  w,
  busy,
  outcome,
  outcomeKey,
  sending,
  onChange,
  onOpen,
  onReadAgain,
  reading,
  place,
  offers,
  signOutcome,
  onSignIn,
}: {
  view: HomeOnlineView;
  w: HomeOnlineWords;
  busy: boolean;
  outcome: { alert: boolean; text: string } | null;
  outcomeKey: string;
  sending: HomeOnlineChange | null;
  onChange: (next: HomeOnlineChange) => void;
  onOpen: (open: Open) => void;
  onReadAgain: () => void;
  reading: boolean;
  place: HomeOnlineSignInPlace;
  offers: ReadonlyMap<string, HomeOnlineSignInOffer>;
  signOutcome: { alert: boolean; text: string } | null;
  onSignIn: (
    account: HomeOnlineAccountView,
    offer: Extract<HomeOnlineSignInOffer, { offer: 'shown' }>,
  ) => void;
}) {
  const ids = useId();
  const o = useHouseholdOptions();
  const notice = place === 'older' && !view.signInMissing ? null : homeOnlineSignInNotice(place, o);
  const sendingOf = (account: string) =>
    sending !== null && 'account' in sending && sending.account === account;
  return (
    <>
      {notice ? (
        <Notice icon={KeyRound} data={place === 'older' ? 'online-sign-in' : `online-sign-in-${place}`}>
          <strong>{notice.title}.</strong> {notice.line}
        </Notice>
      ) : null}
      {signOutcome ? (
        <Notice
          icon={signOutcome.alert ? CircleAlert : CircleCheck}
          role={signOutcome.alert ? 'alert' : undefined}
          data="online-sign-in-outcome"
        >
          {signOutcome.text}
        </Notice>
      ) : null}
      {outcome ? (
        <Notice
          icon={outcome.alert ? CircleAlert : CircleCheck}
          role={outcome.alert ? 'alert' : undefined}
          data={`online-${outcomeKey}`}
        >
          {outcome.text}
        </Notice>
      ) : null}
      {/* The whole row is the switch's target; its words name it and say what on and off mean. */}
      <label className={x.switch} htmlFor={`${ids}-toggle`} data-online-switch={view.on ? 'on' : 'off'}>
        <span className={x.switchText}>
          <strong id={`${ids}-switch`}>{w.box.label}</strong>
          <small id={`${ids}-switch-line`}>{view.onLine}</small>
        </span>
        <Toggle
          id={`${ids}-toggle`}
          checked={view.on}
          disabled={busy}
          aria-labelledby={`${ids}-switch`}
          aria-describedby={`${ids}-switch-line`}
          onCheckedChange={(on) => onChange({ kind: 'switch', on })}
        />
      </label>
      {view.boxOff ? (
        <Notice icon={CirclePause} data="online-box-off">
          {view.boxOff}
        </Notice>
      ) : null}
      {view.none ? (
        <p className={c.status} data-online-none="">
          {view.none}
        </p>
      ) : null}
      {view.accounts.map((a) => {
        const offer: HomeOnlineSignInOffer = offers.get(a.account) ?? { offer: 'none' };
        return (
          <div key={a.account} className={x.account} data-online-account={a.account}>
            <Row
              icon={MARK[a.tone]}
              tone={TONE[a.tone]}
              title={a.label}
              detail={`${a.provider} · ${a.statusText}`}
              data={`online-account:${a.account}`}
            />
            <div className={x.body}>
              <p className={x.line} data-online-status={a.status}>
                {homeOnlineSignInStatusLine(a.status, place, o) ?? a.statusLine}
              </p>
              <ul className={x.facts}>
                <li>{a.asked}</li>
                <li>{a.granted}</li>
                {a.unused ? <li data-online-unused="">{a.unused}</li> : null}
                <li data-online-consent="">{a.consent}</li>
                {a.failure ? (
                  <li className={x.warn} data-online-failure="">
                    {a.failure}
                  </li>
                ) : null}
                <li data-online-quota={a.readsLeft}>{a.quota}</li>
                <li>{a.lastRead}</li>
              </ul>
              <h3 className={x.sub}>{w.appliances.title}</h3>
              {a.appliances.length === 0 ? (
                <p className={x.facts}>{w.appliances.none}</p>
              ) : (
                <ul className={x.appliances}>
                  {a.appliances.map((ap) => (
                    <li key={ap.appliance} className={x.appliance} data-online-appliance={ap.appliance}>
                      <span className={x.applianceTitle}>{ap.title}</span>
                      <span>{ap.state}</span>
                      {ap.when ? (
                        <span
                          className={ap.fresh ? x.current : x.notCurrent}
                          data-online-fresh={String(ap.fresh)}
                        >
                          {ap.when}
                        </span>
                      ) : null}
                      {ap.notes.length ? <span className={x.notCurrent}>{ap.notes.join(' · ')}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
              {a.appliances.length > 0 ? <p className={x.facts}>{w.appliances.readOnly}</p> : null}
              {offer.offer === 'blocked' ? (
                <p className={si.blocked} data-online-sign-in-blocked={offer.why}>
                  {offer.text}
                </p>
              ) : null}
              <div className={x.actions}>
                {offer.offer === 'shown' ? (
                  <Button
                    icon={KeyRound}
                    primary={!offer.again}
                    onClick={() => onSignIn(a, offer)}
                    disabled={busy}
                    label={fillWords(w.act.of, { action: offer.label, label: a.label })}
                  >
                    {offer.label}
                  </Button>
                ) : null}
                {a.may.on || a.may.off ? (
                  <Button
                    onClick={() =>
                      onChange({ kind: 'enable', account: a.account, label: a.label, on: a.may.on })
                    }
                    disabled={busy}
                    label={fillWords(w.act.of, { action: a.may.on ? w.act.on : w.act.off, label: a.label })}
                  >
                    {sendingOf(a.account) && sending?.kind === 'enable'
                      ? w.act.sending
                      : a.may.on
                        ? w.act.on
                        : w.act.off}
                  </Button>
                ) : null}
                {a.may.renew ? (
                  <Button
                    onClick={() => onOpen({ kind: 'renew', account: a })}
                    disabled={busy}
                    label={fillWords(w.act.of, { action: w.act.renew, label: a.label })}
                  >
                    {w.act.renew}
                  </Button>
                ) : null}
                {a.may.revoke ? (
                  <Button
                    onClick={() => onOpen({ kind: 'revoke', account: a })}
                    disabled={busy}
                    label={fillWords(w.act.of, { action: w.act.revoke, label: a.label })}
                  >
                    {w.act.revoke}
                  </Button>
                ) : null}
                {a.may.forget ? (
                  <Button
                    onClick={() => onChange({ kind: 'forget', account: a.account, label: a.label })}
                    disabled={busy}
                    label={fillWords(w.act.of, { action: w.act.forget, label: a.label })}
                  >
                    {sendingOf(a.account) && sending?.kind === 'forget' ? w.act.sending : w.act.forget}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
      {view.full ? (
        <p className={c.status} data-online-full="">
          {view.full}
        </p>
      ) : null}
      <div className={x.again}>
        <Button icon={RefreshCw} onClick={onReadAgain} disabled={reading}>
          {w.access.readAgain}
        </Button>
      </div>
    </>
  );
}

function SheetProblem({ outcome }: { outcome: { alert: boolean; text: string } | null }) {
  return outcome?.alert ? (
    <Notice icon={CircleAlert} role="alert" data="online-sheet-problem">
      {outcome.text}
    </Notice>
  ) : null;
}

/** Renewing consent for some days from now, or revoking an account at once. */
function AccountSheet({
  kind,
  account,
  w,
  o,
  outcome,
  busy,
  onSend,
  onClose,
}: {
  kind: 'renew' | 'revoke';
  account: HomeOnlineAccountView;
  w: HomeOnlineWords;
  o: HomeViewOptions;
  outcome: { alert: boolean; text: string } | null;
  busy: boolean;
  onSend: (next: HomeOnlineChange) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const [days, setDays] = useState<HomeOnlineDays | null>(null);
  const [tried, setTried] = useState(false);
  const label = account.label;
  const renew = kind === 'renew';
  return (
    <Sheet
      open
      onClose={onClose}
      title={fillWords(renew ? w.renew.title : w.revoke.title, { label })}
      data={`online-${kind}`}
      actions={
        <>
          <Button onClick={onClose}>{renew ? w.renew.cancel : w.revoke.cancel}</Button>
          <Button
            primary
            disabled={busy}
            onClick={() => {
              setTried(true);
              if (renew && days === null) return;
              void onSend(
                renew && days !== null
                  ? { kind: 'renew', account: account.account, label, days }
                  : { kind: 'revoke', account: account.account, label },
              );
            }}
          >
            {busy ? w.act.sending : renew ? w.renew.confirm : w.revoke.confirm}
          </Button>
        </>
      }
    >
      <SheetProblem outcome={outcome} />
      {renew ? (
        <fieldset className={c.fields}>
          <legend className={c.legend}>{w.days.legend}</legend>
          {HOME_ONLINE_DAYS.map((d) => (
            <label key={d} className={c.option}>
              <input type="radio" name={`${id}-days`} checked={days === d} onChange={() => setDays(d)} />
              {homeOnlineDaysText(d, o)}
            </label>
          ))}
          <p className={c.status}>{w.renew.line}</p>
          {tried && days === null ? <p className={c.problem}>{homeOnlineMissingText('days', o)}</p> : null}
        </fieldset>
      ) : (
        <p className={c.status}>{w.revoke.line}</p>
      )}
    </Sheet>
  );
}

/** A new account: the owner names it and picks what it may read, for how long and how often; nothing is picked for them. */
function AddSheet({
  view,
  w,
  o,
  outcome,
  sending,
  busy,
  returnTo,
  onAdd,
  onClose,
}: {
  view: HomeOnlineView;
  w: HomeOnlineWords;
  o: HomeViewOptions;
  outcome: { alert: boolean; text: string } | null;
  sending: boolean;
  busy: boolean;
  returnTo: RefObject<HTMLButtonElement | null>;
  onAdd: (create: HomeOnlineCreate) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<HomeOnlineDraft>(HOME_ONLINE_EMPTY_DRAFT);
  const [tried, setTried] = useState(false);
  const choice = homeOnlineDraftChoice(draft, view.providers);
  const missing = tried && !choice.ok ? choice.missing : [];
  const only = view.providers.length === 1 ? view.providers[0] : null;
  const provider = view.providers.find((p) => p.provider === (draft.provider ?? only?.provider)) ?? null;
  const set = (next: Partial<HomeOnlineDraft>) => setDraft((d) => ({ ...d, ...next }));
  const toggle = (scope: OnlineScope, on: boolean) =>
    set({ scopes: on ? [...draft.scopes, scope] : draft.scopes.filter((s) => s !== scope) });
  const problem = (what: (typeof missing)[number]) =>
    missing.includes(what) ? <p className={c.problem}>{homeOnlineMissingText(what, o)}</p> : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={w.form.title}
      returnTo={returnTo}
      data="online-add"
      actions={
        <>
          <Button onClick={onClose}>{w.form.cancel}</Button>
          <Button
            primary
            icon={Plus}
            disabled={busy}
            onClick={() => {
              setTried(true);
              if (choice.ok) void onAdd(choice.create);
            }}
          >
            {sending ? w.act.sending : w.form.add}
          </Button>
        </>
      }
    >
      <SheetProblem outcome={outcome} />
      {only ? (
        <p className={c.status} data-online-provider={only.provider}>
          {w.form.provider}: {only.name}
        </p>
      ) : (
        <fieldset className={c.fields}>
          <legend className={c.legend}>{w.form.provider}</legend>
          {view.providers.map((p) => (
            <label key={p.provider} className={c.option}>
              <input
                type="radio"
                name={`${id}-provider`}
                checked={draft.provider === p.provider}
                onChange={() => set({ provider: p.provider, scopes: [] })}
              />
              {p.name}
            </label>
          ))}
          {problem('provider')}
        </fieldset>
      )}
      <div className={c.fields}>
        <label className={c.legend} htmlFor={`${id}-label`}>
          {w.form.label}
        </label>
        <input
          id={`${id}-label`}
          className={x.input}
          value={draft.label}
          maxLength={64}
          autoComplete="off"
          aria-describedby={`${id}-label-hint`}
          onChange={(e) => set({ label: e.target.value })}
        />
        <p id={`${id}-label-hint`} className={x.hint}>
          {w.form.labelHint}
        </p>
        {problem('label')}
      </div>
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.form.scopes}</legend>
        {(provider?.scopes ?? []).map((scope) => (
          <label key={scope} className={c.option}>
            <input
              type="checkbox"
              checked={draft.scopes.includes(scope)}
              onChange={(e) => toggle(scope, e.target.checked)}
            />
            {w.scopes[scope]}
          </label>
        ))}
        <p className={c.status}>{w.form.scopesLine}</p>
        {problem('scopes')}
      </fieldset>
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.days.legend}</legend>
        {HOME_ONLINE_DAYS.map((d) => (
          <label key={d} className={c.option}>
            <input
              type="radio"
              name={`${id}-days`}
              checked={draft.days === d}
              onChange={() => set({ days: d })}
            />
            {homeOnlineDaysText(d, o)}
          </label>
        ))}
        {problem('days')}
      </fieldset>
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.form.budget}</legend>
        {HOME_ONLINE_BUDGET_KEYS.map((b) => (
          <label key={b} className={c.option}>
            <input
              type="radio"
              name={`${id}-budget`}
              checked={draft.budget === b}
              onChange={() => set({ budget: b })}
            />
            {w.form.budgets[b]}
          </label>
        ))}
        {problem('budget')}
      </fieldset>
      <p className={cx(c.status, x.hint)}>{w.form.off}</p>
    </Sheet>
  );
}
