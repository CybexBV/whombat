/**
 * The browser mediates private Chat and Home. Neither box opens a connection to the other. One tab holds both sessions
 * and the reviewed question, in memory only: Whombat Home on a phone opens this page for it (docs/decisions/
 * product-apps.md), and no other tab, storage or address ever carries a review.
 *
 * The person's assistant choice for the home decides where a question may go (PAPP-18): Off shows no Ask; a chosen
 * Whombat is picked for them and nothing else is offered while it is away; its rights narrow what Ask helps with.
 * Nothing chosen, or Skip for now, lets them pick one of their own Whombats each time. Sharing, review and applying
 * read the choice again (`askFromHome`, `reviewHomeOffer`).
 */
import { useNavigate } from '@tanstack/react-router';
import { HOME_BOX_STATUS_KEY } from '@whombat/client/home-box/react';
import { type HaWhombatSource, mayAskWhombat } from '@whombat/client/home-box/v2';
import {
  dismissHomeOffer,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  type HomeAskStart,
  type HomeOffer,
  type HomeReview,
  type HomeThread,
  homeMayAsk,
  homeQuestionWords,
  homeSuggestion,
  homeSuggestionNote,
} from '@whombat/client/home-box-app';
import {
  type HomeAskAgent,
  type HomeAskProps,
  type HomePicker,
  homeAskGateWords,
  useHomeAgentLink,
  useHomeAsk,
  useHomeConnectorCard,
  useHomeReview,
} from '@whombat/client/home-box-app/react';
import { chatThreadHref } from '@whombat/core';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAppServices } from '../../app/appServicesContext';
import { Button } from '../../components/Button';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import ds from '../homeBox/HomeDiscovery.module.css';
import { webHomeAgentPasskeyList } from './agentConnect';
import { webHomeAgentLinks } from './agentLinks';
import { type HomeBoxHere, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import { type HomeConnectorCard, HomeConnectorChatReview } from './HomeConnectorChat';
import connectorStyles from './HomeConnectorChat.module.css';
import home from './HomePeoplePage.module.css';
import s from './HomeQuestion.module.css';
import type { HomeBoxHub } from './hub';
import { ensureHomeBoxHubReady, getReadyHomeBoxHub } from './lazyHub';
import { useHomeAssistantSources } from './useHomeAssistantSources';
import { useWarmWebHomeQueryClient } from './warmPool';

/** One of a Home question's choices as a labelled select. */
export function HomeQuestionPicker({ picker, disabled }: { picker: HomePicker; disabled?: boolean }) {
  const { tag } = useWebI18n();
  const { choices, label, selected, select } = picker;
  return (
    <label className={ds.field}>
      {label}
      <select
        className={ds.select}
        disabled={disabled || !choices.length}
        value={selected}
        onChange={(e) => select(e.target.value)}
      >
        {!selected ? <option value="">{homeQuestionWords(tag).choose}</option> : null}
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Consent({ close, ...props }: HomeAskProps & { close: () => void }) {
  const form = useHomeAsk(props);
  const { w } = form;
  if (form.blocked)
    // Off, the chosen Whombat away, or nothing here it may help with: say why, and offer no other Whombat instead.
    return (
      <div className={ds.stack} data-home-question="" data-home-ask-blocked="">
        <div className={ds.feedbackWarn} role="alert">
          {form.error}
        </div>
        <div className={home.dialogActions}>
          <Button size="lg" className={home.dialogButton} variant="secondary" onClick={close}>
            {w.cancel}
          </Button>
          <Button size="lg" className={home.dialogButton} variant="primary" disabled>
            {w.send}
          </Button>
        </div>
      </div>
    );
  return (
    <div className={ds.stack} data-home-question="">
      {form.title ? <strong>{form.title}</strong> : null}
      <div className={s.pickers}>
        {form.pickers.map((p) => (
          <HomeQuestionPicker key={p.label} picker={p} disabled={form.busy} />
        ))}
      </div>
      {form.assistant ? (
        <div className={ds.muted} data-home-ask-assistant="">
          {form.assistant}
        </div>
      ) : null}
      {form.scope ? <div className={ds.muted}>{form.scope}</div> : null}
      {form.toggle ? (
        <label className={ds.fieldInline}>
          <input
            type="checkbox"
            checked={form.extra}
            disabled={form.busy}
            onChange={(e) => form.include(e.target.checked)}
          />
          {form.toggle}
        </label>
      ) : null}
      <label className={ds.field}>
        {w.question}
        <textarea
          className={ds.input}
          style={{ height: 'auto', paddingBlock: 8 }}
          rows={2}
          maxLength={400}
          placeholder={form.hint}
          autoComplete="off"
          disabled={form.busy}
          value={form.question}
          onChange={(e) => form.write(e.target.value)}
        />
      </label>
      {form.preview ? (
        <div className={ds.field}>
          <strong>{form.previewTitle}</strong>
          <div className={s.preview}>{form.preview}</div>
        </div>
      ) : null}
      <p className={ds.muted}>{w.privacy}</p>
      {form.loading ? <div role="status">{form.waiting}</div> : null}
      {form.error ? (
        <div className={ds.feedbackWarn} role="alert">
          {form.error}
        </div>
      ) : null}
      <div className={home.dialogActions}>
        <Button
          size="lg"
          className={home.dialogButton}
          variant="secondary"
          disabled={form.busy}
          onClick={close}
        >
          {w.cancel}
        </Button>
        <Button
          size="lg"
          className={home.dialogButton}
          variant="primary"
          disabled={!form.canSend}
          onClick={() => void form.send()}
        >
          {form.busy ? w.loading : w.send}
        </Button>
      </div>
    </div>
  );
}

export function HomeAsk({ start }: { start: HomeAskStart }) {
  const here = useHomeBoxHere();
  return here?.state.phase === 'open' && homeMayAsk(here.role) && here.hub.assistantSources ? (
    <HomeButton
      key={JSON.stringify([here.box, here.state.you.person, here.role, start.kind])}
      here={here}
      start={start}
    />
  ) : null;
}

/**
 * Whose choice this is: the home and the person the Home box's session names. It stays while the session drops for a
 * moment; another person in this browser is another choice.
 */
function useWho(here: HomeBoxHere): HomeAgentLinkKey | null {
  const last = useRef<HomeAgentLinkKey | null>(null);
  if (here.state.phase === 'open') {
    const person = here.state.you.person;
    if (last.current?.home !== here.box || last.current.person !== person)
      last.current = { home: here.box, person };
  }
  return last.current?.home === here.box ? last.current : null;
}

const NO_SOURCES = (): readonly HaWhombatSource[] => [];
const NO_SUBSCRIBE = () => () => {};

/**
 * The person's choice for this home alone, for whether a page offers Ask: no Whombat is read for it. Off, or not known
 * yet, offers none; a chosen assistant that may not help with this page, or is away, still offers it, and the form
 * says why.
 */
function useAskChoice(here: HomeBoxHere): HomeAgentLink | null {
  const { tag } = useWebI18n();
  const who = useWho(here);
  const { link } = useHomeAgentLink({
    connection: here.connection,
    who,
    store: webHomeAgentLinks(),
    sources: NO_SOURCES,
    subscribe: NO_SUBSCRIBE,
    locale: tag,
  });
  return link;
}

/**
 * The person's choice against their Whombats, while the form is open: the app's sessions with them are read, the
 * passkey list says which aren't connected in this tab, and Home's own boxes are never offered.
 */
export function useAskAgent(here: HomeBoxHere, chats: ReturnType<typeof useHomeAskChats>): HomeAskAgent {
  const { tag } = useWebI18n();
  const who = useWho(here);
  const store = webHomeAgentLinks();
  const { resolved } = useHomeAgentLink({
    connection: here.connection,
    who,
    store,
    sources: chats.sources,
    subscribe: chats.subscribe,
    known: chats.known,
    passkey: webHomeAgentPasskeyList,
    homes: () => here.hub.entries().map((e) => e.box),
    hold: chats.hold,
    locale: tag,
  });
  return { resolved, local: store };
}
/**
 * The person's Whombats for a question from Home, read while the page shows the entry, and how the thread it started
 * opens: in this page's own Chat on a Whombat's own page, else in that Whombat. `sources` are all the app knows for the
 * choice's discovery (also one away or a member's, so neither reads as one to connect); `askable` are only those a
 * question may go to.
 */
export function useHomeAskChats(here: HomeBoxHere, enabled = true) {
  const navigate = useNavigate();
  const all = useHomeAssistantSources(here.hub, enabled);
  const { local, sources, subscribe } = all;
  const askable = () => sources().filter(mayAskWhombat);
  const stamp = () =>
    JSON.stringify(
      sources().map((s) => [
        s.device,
        s.name,
        s.owner,
        !!s.connecting,
        !!s.member,
        s.peer ?? null,
        s.session?.state().status,
      ]),
    );
  useSyncExternalStore(subscribe, stamp, stamp);
  const openThread = (device: string, id: string) => {
    if (local) void navigate({ to: '/chat', search: { thread: id } } as never);
    else here.hub.openWhombat(device, chatThreadHref('chat', id));
  };
  return { ...all, askable, openThread };
}

function HomeButton({ here, start }: { here: HomeBoxHere; start: HomeAskStart }) {
  // Keep the exact choice that opened the preview. The connector reader checks it against Home again on send.
  const [asking, ask] = useState<HomeAskStart | null>(null);
  const open = asking !== null;
  const [busy, working] = useState(false);
  const { tag } = useWebI18n();
  const { entry } = here;
  const w = homeQuestionWords(tag);
  // Off, or not known yet: no Ask, and no way round it.
  const choice = useAskChoice(here);
  const offered = !!choice && choice.kind !== 'off';
  const chats = useHomeAskChats(here, offered || open);
  // A chosen assistant keeps Ask while it is away or another Whombat is a member's: the form says why nothing goes. With
  // nothing chosen, only a Whombat a question may go to offers Ask (a member's alone doesn't).
  const known = chats.sources();
  const usable = choice?.kind === 'chosen' ? known.length > 0 : known.some(mayAskWhombat);
  if ((!usable || !offered) && !open) return null;
  const name = entry.name ?? entry.fingerprint;
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        data-home-ask=""
        onClick={() => {
          chats.hold();
          ask(start);
        }}
      >
        {start.kind === 'rule' ? w.newRule : w.ask}
      </Button>
      <Modal
        open={open}
        onOpenChange={(value) => {
          if (!busy && !value) ask(null);
        }}
      >
        <ModalTitle>
          {w.ask} · {name}
        </ModalTitle>
        {asking ? (
          <AskForm
            key={here.box}
            here={here}
            chats={chats}
            busy={busy}
            working={working}
            homeName={name}
            start={asking}
            close={() => ask(null)}
            sent={(device, id) => {
              ask(null);
              chats.openThread(device, id);
            }}
          />
        ) : null}
      </Modal>
    </>
  );
}

/** The form, with the person's choice read against their Whombats only while it is open. */
function AskForm({
  here,
  chats,
  ...props
}: Omit<HomeAskProps, 'agent' | 'connection' | 'sources' | 'locale'> & {
  here: HomeBoxHere;
  chats: ReturnType<typeof useHomeAskChats>;
  close: () => void;
}) {
  const { tag } = useWebI18n();
  const agent = useAskAgent(here, chats);
  return (
    <Consent {...props} agent={agent} locale={tag} connection={here.connection} sources={chats.askable()} />
  );
}

export function HomeSuggestion({ thread }: { thread: HomeThread }) {
  const { tag } = useWebI18n();
  const { client } = useAppServices();
  const [taken, take] = useState<HomeOffer | null>(null);
  const [closed, close] = useState(false);
  const w = homeQuestionWords(tag);
  const connector = useHomeConnectorCard(thread, client.session, tag);
  if (connector) return <ConnectorSuggestion key={connector.offer?.key ?? 'manual'} card={connector} />;
  // Home can ask about an unverified model and get words alone. Keep the directory within reach.
  const request = thread.root.card?.kind === 'pill' && thread.root.card.homeConnectorRequest;
  if (request && !thread.root.deletedAt)
    return (
      <ConnectorSuggestion
        card={{ ...w.connector, title: request.family, note: w.connector.manual, offer: null }}
      />
    );
  const offer = homeSuggestion(client.session, thread);
  if (closed) return null;
  if (taken)
    return (
      <Review
        offer={taken}
        close={() => {
          dismissHomeOffer(taken);
          close(true);
        }}
      />
    );
  if (offer === 'opening')
    return (
      <p className={ds.muted}>
        {w.routine.notIncluded} {w.routine.missing.open}
      </p>
    );
  if (!offer) {
    // Only the tab that asked holds the review: another tab, or this one after a reload, says where it is.
    const note = homeSuggestionNote(thread, tag);
    return note ? <p className={ds.muted}>{note}</p> : null;
  }
  return (
    <div className={ds.rowActions}>
      <Button variant="primary" size="sm" onClick={() => take(offer)}>
        {w.review}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          dismissHomeOffer(offer);
          close(true);
        }}
      >
        {w.dismiss}
      </Button>
    </div>
  );
}
function ConnectorSuggestion({ card }: { card: HomeConnectorCard }) {
  // A changed or expired offer closes its review. A new one needs a new tap.
  const [opening, show] = useState<HomeConnectorCard | null>(null);
  return (
    <div className={connectorStyles.card} data-home-connector-chat="">
      <strong>{card.title}</strong>
      <div className={ds.muted}>{card.note}</div>
      <Button size="lg" onClick={() => show(card)}>
        {card.open}
      </Button>
      {opening ? <Review connector={opening} close={() => show(null)} /> : null}
    </div>
  );
}

type ReviewProps = { close: () => void } & (
  | { offer: HomeOffer; connector?: never }
  | { offer?: never; connector: HomeConnectorCard }
);

function Review({ offer, connector, close }: ReviewProps) {
  const hub = useHomeHub();
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const syncReady = getReadyHomeBoxHub(hub);
  const [loaded, setLoaded] = useState<{ forHub: HomeBoxHub; ready: HomeBoxHub } | null>(null);
  const [failedHub, setFailedHub] = useState<HomeBoxHub | null>(null);
  const [busy, setBusy] = useState(false);
  const readyHub = syncReady ?? (loaded?.forHub === hub ? loaded.ready : null);
  const failed = hub !== null && failedHub === hub;
  const waiting = Boolean(hub && !readyHub && !failed);

  // Wait for a lazy hub to load before calling `useHomeReview`, which fails closed on a null connection.
  useEffect(() => {
    if (!hub || syncReady) return;
    let live = true;
    void ensureHomeBoxHubReady(hub).then(
      (resolved) => {
        if (!live) return;
        if (resolved) setLoaded({ forHub: hub, ready: resolved });
        else setFailedHub(hub);
      },
      () => {
        if (live) setFailedHub(hub);
      },
    );
    return () => {
      live = false;
    };
  }, [hub, syncReady]);

  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <ModalTitle>{connector?.title ?? w.review}</ModalTitle>
      {waiting ? (
        <div className={ds.stack}>
          <div role="status">{w.checking}</div>
          <div className={home.dialogActions}>
            <Button size="lg" className={home.dialogButton} variant="secondary" onClick={close}>
              {w.dismiss}
            </Button>
          </div>
        </div>
      ) : connector ? (
        <HomeConnectorChatReview hub={failed ? null : readyHub} card={connector} close={close} />
      ) : (
        <ReviewBody hub={failed ? null : readyHub} offer={offer} close={close} onBusy={setBusy} />
      )}
    </Modal>
  );
}

function ReviewBody({
  hub,
  offer,
  close,
  onBusy,
}: {
  hub: HomeBoxHub | null;
  offer: HomeOffer;
  close: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { tag } = useWebI18n();
  const { client } = useAppServices();
  const entry = useHomeBoxEntries(hub).find((e) => e.box === offer.box && e.state === 'ready');
  const box = entry?.box ?? null;
  const connection = useMemo(() => (hub && box ? hub.connection(box) : null), [hub, box]);
  const { review, w, result, busy, confirm } = useHomeReview(offer, client.session, connection, tag);
  const homeCache = useWarmWebHomeQueryClient(offer.box, hub);
  async function apply() {
    const outcome = await confirm();
    if (!outcome || outcome === 'refused' || outcome === 'changed') return;
    // Home's live listener is off while Chat is open. A sent command (even with a lost reply) can
    // change a routine or a reading. Let this home's pages read again, without fetching from Chat.
    void homeCache.invalidateQueries({ queryKey: [HOME_BOX_STATUS_KEY[0], 'homeBox'], refetchType: 'none' });
  }
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
  return (
    <div className={ds.stack}>
      {result ? (
        <div role="status">{result}</div>
      ) : review?.routine ? (
        <RoutineReview review={review} routine={review.routine} />
      ) : review ? (
        <>
          <div>
            {review.home} · {review.by}
          </div>
          <strong>{review.device}</strong>
          <div style={{ whiteSpace: 'pre-line' }} className={ds.muted}>
            {review.now}
          </div>
          {review.rule ? (
            <>
              <strong>{review.rule}</strong>
              <div>{review.says}</div>
            </>
          ) : null}
          <strong>{review.change}</strong>
        </>
      ) : (
        <div role="status">{w.checking}</div>
      )}
      <div className={home.dialogActions}>
        <Button size="lg" className={home.dialogButton} variant="secondary" disabled={busy} onClick={close}>
          {result ? w.close : w.dismiss}
        </Button>
        {review && !result ? (
          <Button
            size="lg"
            className={home.dialogButton}
            variant="primary"
            disabled={busy}
            onClick={() => void apply()}
          >
            {busy ? w.loading : review.confirmLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A routine before it is saved: when it starts, every step it takes, when it won't, what it leaves out (the alarm, locks,
 * opening anything) and why it might not start, then the automation Home drafted and that it saves switched off.
 */
function RoutineReview({
  review,
  routine,
}: {
  review: HomeReview;
  routine: NonNullable<HomeReview['routine']>;
}) {
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const g = homeAskGateWords(tag);
  return (
    <div className={s.review} data-home-routine-review="">
      <div className={ds.muted}>
        {review.home} · {review.by}
      </div>
      <strong>{review.device}</strong>
      <section className={s.part} aria-label={g.review.steps}>
        <h3 className={s.partTitle}>{g.review.steps}</h3>
        <ol className={s.steps}>
          {routine.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {routine.guests ? <div className={ds.muted}>{routine.guests}</div> : null}
      </section>
      {routine.missing.length ? (
        <section className={s.part} aria-label={w.routine.notIncluded}>
          <h3 className={s.partTitle}>{w.routine.notIncluded}</h3>
          <ul className={s.gaps}>
            {routine.missing.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {routine.warnings.length ? (
        <section className={s.warnings} aria-label={g.review.warnings}>
          <h3 className={s.partTitle}>{g.review.warnings}</h3>
          {routine.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </section>
      ) : null}
      {review.rule ? (
        <div className={s.part}>
          <strong>{review.rule}</strong>
          {review.says ? <div className={ds.muted}>{review.says}</div> : null}
        </div>
      ) : null}
      <strong>{review.change}</strong>
    </div>
  );
}
