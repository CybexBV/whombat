/** The browser mediates private Chat and Home. Neither box opens a connection to the other. */
import { useNavigate } from '@tanstack/react-router';
import {
  dismissHomeOffer,
  type HomeAskStart,
  type HomeChatSource,
  type HomeOffer,
  type HomeThread,
  homeMayAsk,
  homeOffer,
  homeQuestionWords,
} from '@whombat/client/home-box-app';
import {
  type HomeAskProps,
  type HomePicker,
  useHomeAsk,
  useHomeReview,
} from '@whombat/client/home-box-app/react';
import { useMyRole } from '@whombat/client/react';
import { chatThreadHref } from '@whombat/core';
import { useState, useSyncExternalStore } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import ds from '../homeBox/HomeDiscovery.module.css';
import { type HomeBoxHere, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import home from './HomePeoplePage.module.css';
import s from './HomeQuestion.module.css';

function Picker({ picker, disabled }: { picker: HomePicker; disabled?: boolean }) {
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
  return (
    <div className={ds.stack} data-home-question="">
      {form.title ? <strong>{form.title}</strong> : null}
      <div className={s.pickers}>
        {form.pickers.map((p) => (
          <Picker key={p.label} picker={p} disabled={form.busy} />
        ))}
      </div>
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
      {form.loading ? <div role="status">{w.loading}</div> : null}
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
    <HomeButton here={here} start={start} />
  ) : null;
}
function HomeButton({ here, start }: { here: HomeBoxHere; start: HomeAskStart }) {
  const [open, show] = useState(false);
  const [busy, working] = useState(false);
  const { tag } = useWebI18n();
  const navigate = useNavigate();
  const { managed, session, queries, queryClient } = useAppServices();
  const { hub, entry, connection } = here;
  const w = homeQuestionWords(tag);
  // A Whombat's own page has the same router for Home and Chat and no pool. Read its own cache
  // here, never put a Whombat's identity into the Home page's separate query cache.
  const local = managed?.page?.kind === 'box' && !managed.unified ? managed : null;
  const sources = (): readonly HomeChatSource[] => {
    if (!local) return hub.assistantSources?.() ?? [];
    const me = queryClient.getQueryData(queries.me.get().queryKey);
    if (me?.memberships[0]?.role !== 'owner' || session.state().status !== 'open') return [];
    return [
      {
        device: local.applianceId,
        session,
        owner: true,
        name: local.applianceName ?? local.applianceFingerprint,
      },
    ];
  };
  const stamp = () =>
    JSON.stringify(sources().map((s) => [s.device, s.name, s.owner, s.session?.state().status]));
  useSyncExternalStore(hub.subscribe, stamp, stamp);
  if (!sources().length && !open) return null;
  const name = entry.name ?? entry.fingerprint;
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        data-home-ask=""
        onClick={() => {
          hub.holdWhombats();
          show(true);
        }}
      >
        {start.kind === 'rule' ? w.newRule : w.ask}
      </Button>
      <Modal
        open={open}
        onOpenChange={(value) => {
          if (!busy) show(value);
        }}
      >
        <ModalTitle>
          {w.ask} · {name}
        </ModalTitle>
        {open ? (
          <Consent
            busy={busy}
            working={working}
            key={here.box}
            homeName={name}
            locale={tag}
            connection={connection}
            sources={sources()}
            start={start}
            close={() => show(false)}
            sent={(device, id) => {
              show(false);
              if (local) void navigate({ to: '/chat', search: { thread: id } } as never);
              else hub.openWhombat(device, chatThreadHref('chat', id));
            }}
          />
        ) : null}
      </Modal>
    </>
  );
}

/** New private Chat only. The destination is pinned to this Whombat. */
export function AskAboutHome({ burrow, onStarted }: { burrow: string; onStarted: (id: string) => void }) {
  const { tag } = useWebI18n();
  const { managed, client } = useAppServices();
  const role = useMyRole(burrow);
  const hub = useHomeHub();
  const homes = useHomeBoxEntries(hub).filter((e) => e.state === 'ready');
  const [open, show] = useState(false);
  const [busy, working] = useState(false);
  const [selected, select] = useState('');
  if (!hub || !managed || !homes.length || !role.known || role.role !== 'owner') return null;
  const w = homeQuestionWords(tag);
  const source: HomeChatSource = {
    device: managed.applianceId,
    session: client.session,
    owner: true,
    name: managed.applianceName ?? w.destination,
  };
  const entry = homes.find((e) => e.box === selected) ?? (!selected && homes.length === 1 ? homes[0] : null);
  const connection = open && entry ? hub.connection(entry.box) : null;
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => show(true)}>
        {w.about}
      </Button>
      <Modal
        open={open}
        onOpenChange={(value) => {
          if (!busy) show(value);
        }}
      >
        <ModalTitle>{w.about}</ModalTitle>
        <div className={ds.stack}>
          <Picker
            disabled={busy}
            picker={{
              label: w.homeBox,
              choices: homes.map((e) => ({ id: e.box, name: e.name ?? e.fingerprint })),
              selected: entry?.box ?? '',
              select,
            }}
          />
          {entry && connection ? (
            <Consent
              busy={busy}
              working={working}
              key={entry.box}
              locale={tag}
              homeName={entry.name ?? entry.fingerprint}
              sources={[source]}
              connection={connection}
              start={{ kind: 'chat' }}
              close={() => show(false)}
              sent={(_, id) => {
                show(false);
                onStarted(id);
              }}
            />
          ) : null}
        </div>
      </Modal>
    </>
  );
}

export function HomeSuggestion({ thread }: { thread: HomeThread }) {
  const { tag } = useWebI18n();
  const { client } = useAppServices();
  const [taken, take] = useState<HomeOffer | null>(null);
  const [closed, close] = useState(false);
  const w = homeQuestionWords(tag);
  const offer = homeOffer(client.session, thread);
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
  if (!offer) {
    const card = thread.replies.at(-1)?.card;
    return card?.kind === 'pill' && card.homeProposal ? <p className={ds.muted}>{w.expired}</p> : null;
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
function Review({ offer, close }: { offer: HomeOffer; close: () => void }) {
  const hub = useHomeHub();
  const { tag } = useWebI18n();
  const { client } = useAppServices();
  const entry = useHomeBoxEntries(hub).find((e) => e.box === offer.box && e.state === 'ready');
  const { review, w, result, busy, confirm } = useHomeReview(
    offer,
    client.session,
    entry ? (hub?.connection(entry.box) ?? null) : null,
    tag,
  );
  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <ModalTitle>{w.review}</ModalTitle>
      <div className={ds.stack}>
        {result ? (
          <div role="status">{result}</div>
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
              onClick={() => void confirm()}
            >
              {busy ? w.loading : review.confirmLabel}
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
