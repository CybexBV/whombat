/** The browser alone holds both sessions. Opening a card reads a home only after the person picks it.
 * Confirmation passes local fields to Connectors, which owns setup, review and any subsequent write. */
import { useRouter } from '@tanstack/react-router';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  fillWords,
  HOME_CONNECTOR_ASK_PATH,
  HOME_REVIEW_MS,
  type HomeConnectorOffer,
  type HomeConnectorReview,
  HomeConsentRefused,
  homeBoxName,
  homeConnectorHomes,
  homeMayAsk,
  homeQuestionWords,
  reviewHomeConnector,
} from '@whombat/client/home-box-app';
import {
  homeAskGateWords,
  useHomeConnectionState,
  type useHomeConnectorCard,
} from '@whombat/client/home-box-app/react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppServices } from '../../app/appServicesContext';
import { Button, ButtonLink } from '../../components/Button';
import { useWebI18n } from '../../i18n/provider';
import ds from '../homeBox/HomeDiscovery.module.css';
import { webHomeAgentLinks } from './agentLinks';
import { homeBoxOpener, useHomeBoxEntries, useOpenHomeBox } from './context';
import s from './HomeConnectorChat.module.css';
import { connectorChatIdentity, openHomeConnectorChatDraft } from './HomeConnectorChatDraft';
import { HOME_ENTRY_PATH } from './homeOnlyPath';
import type { HomeBoxHub } from './hub';
import { onWebHomeCacheWipe } from './startCacheWipe';

export type HomeConnectorCard = NonNullable<ReturnType<typeof useHomeConnectorCard>>;

export function HomeConnectorChatReview({
  hub,
  card,
  close,
}: {
  hub: HomeBoxHub | null;
  card: HomeConnectorCard;
  close: () => void;
}) {
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const { offer } = card;
  const homes = useHomeBoxEntries(hub).filter((entry) => entry.state === 'ready');
  const { choices, selected } = offer
    ? homeConnectorHomes(offer, homes)
    : { choices: homes, selected: homes.length === 1 ? homes[0]?.box : null };
  // Never silently switch to another home if the list changes while the dialog is open.
  const [box, choose] = useState(selected);
  const entry = choices.find((item) => item.box === box);
  if (!hub || !choices.length || (box && !entry)) return <Manual close={close} />;
  if (!entry)
    return (
      <div className={s.stack}>
        <strong>{card.chooseHome}</strong>
        {choices.map((item) => (
          <Button className={s.action} key={item.box} onClick={() => choose(item.box)}>
            {homeBoxName(item)}
            {choices.some((other) => other !== item && homeBoxName(other) === homeBoxName(item))
              ? ` · ${item.fingerprint}`
              : null}
          </Button>
        ))}
        <Button className={s.action} variant="ghost" onClick={close}>
          {w.cancel}
        </Button>
      </div>
    );
  return offer ? (
    <Check key={box} entry={entry} hub={hub} offer={offer} close={close} />
  ) : (
    <Manual entry={entry} close={close} />
  );
}

/** No offer, permission or live session: navigation only, never a fallback to a different assistant. */
function Manual({ entry, note, close }: { entry?: HomeBoxEntry; note?: string; close: () => void }) {
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const open = useOpenHomeBox();
  return (
    <div className={s.stack}>
      {entry ? <strong>{homeBoxName(entry)}</strong> : null}
      <div role="status">{note ?? w.connector.manual}</div>
      <div className={s.actions}>
        <Button className={s.action} onClick={close}>
          {w.cancel}
        </Button>
        {entry ? (
          <Button
            className={s.action}
            variant="primary"
            onClick={() => open(entry.box, HOME_CONNECTOR_ASK_PATH)}
          >
            {w.connector.open}
          </Button>
        ) : (
          <ButtonLink className={s.action} variant="primary" href={HOME_ENTRY_PATH}>
            {w.connector.open}
          </ButtonLink>
        )}
      </div>
    </div>
  );
}

// Match Home's review window even when a background tab delays timers or the clock moves back.
function inReviewWindow(until: number) {
  const now = Date.now();
  return now >= until - HOME_REVIEW_MS && now < until;
}

function Check({
  entry,
  hub,
  offer,
  close,
}: {
  entry: HomeBoxEntry;
  hub: HomeBoxHub;
  offer: HomeConnectorOffer;
  close: () => void;
}) {
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const { session, managed } = useAppServices();
  const { history } = useRouter();
  const open = useOpenHomeBox();
  const { box } = entry;
  const name = homeBoxName(entry);
  const device =
    managed?.applianceId ??
    hub.assistantSources?.().find((source) => source.owner && source.session === session)?.device;
  // A background tab can leave the card visible after its deadline. Check before opening Home.
  const connection = useMemo(
    () => (inReviewWindow(offer.until) ? hub.connection(box) : null),
    [hub, box, offer.until],
  );
  const state = useHomeConnectionState(connection);
  const [initial] = useState(() => ({ session, device, connection, chat: connectorChatIdentity(session) }));
  const [ready, setReady] = useState<{ review: HomeConnectorReview; active: () => boolean } | null>(null);
  const [failure, fail] = useState<'refused' | 'unavailable' | null>(null);
  const [picked, pick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);

  useLayoutEffect(() => {
    if (failure) return;
    if (
      !connection ||
      !device ||
      !initial.chat ||
      initial.session !== session ||
      initial.device !== device ||
      initial.connection !== connection ||
      initial.chat !== connectorChatIdentity(session) ||
      state.phase === 'closed' ||
      state.phase === 'refused' ||
      (state.phase === 'open' && !homeMayAsk(state.you.role))
    ) {
      fail('unavailable');
      return;
    }
    const home = connection.session();
    let live = true;
    const active = () =>
      live &&
      initial.chat === connectorChatIdentity(session) &&
      !!home &&
      home === connection.session() &&
      connection.state() === state &&
      inReviewWindow(offer.until);
    const cancel = () => {
      live = false;
      fail('unavailable');
    };
    const offChat = session.onState(() => {
      if (initial.chat !== connectorChatIdentity(session)) cancel();
    });
    const offHome = connection.subscribe(() => {
      if (state.phase === 'open' && !active()) cancel();
    });
    const offRoute = history.subscribe(cancel);
    const offWipe = onWebHomeCacheWipe(cancel);
    window.addEventListener('pagehide', cancel);
    void Promise.resolve().then(async () => {
      if (!live || state.phase !== 'open') return;
      try {
        const review = await reviewHomeConnector(offer, {
          session,
          device,
          box,
          connection,
          homeName: name,
          local: webHomeAgentLinks(),
          active,
          locale: tag,
        });
        if (active()) setReady({ review, active });
        else if (live) cancel();
      } catch (error) {
        if (live) fail(error instanceof HomeConsentRefused ? 'refused' : 'unavailable');
      }
    });
    return () => {
      live = false;
      offChat();
      offHome();
      offRoute();
      offWipe();
      window.removeEventListener('pagehide', cancel);
    };
  }, [box, connection, device, failure, history, initial, name, offer, session, state, tag]);

  if (!inReviewWindow(offer.until)) return <Manual entry={entry} close={close} />;
  if (failure || !device || !connection || (ready && !ready.active()))
    return (
      <Manual
        entry={entry}
        close={close}
        note={failure === 'refused' ? homeAskGateWords(tag).review.refused : w.connector.checkFailed}
      />
    );
  if (!ready)
    return (
      <div className={s.stack}>
        <div role="status">{w.checking}</div>
        <Button className={s.action} onClick={close}>
          {w.cancel}
        </Button>
      </div>
    );

  const { review, active } = ready;
  const equipment = review.equipment;
  const choice = equipment.length === 1 ? (equipment[0]?.id ?? null) : picked;
  const canContinue = !equipment.length || equipment.some((item) => item.id === choice);
  const confirm = async () => {
    if (submitted.current || !canContinue) return;
    if (!active()) return fail('unavailable');
    submitted.current = true;
    setBusy(true);
    try {
      await review.confirm(choice, active, (draft) =>
        openHomeConnectorChatDraft({
          draft,
          connection,
          session,
          history,
          hosted: homeBoxOpener(managed) === 'app',
          until: review.until,
          open: () => open(box, HOME_CONNECTOR_ASK_PATH),
        }),
      );
    } catch (error) {
      fail(error instanceof HomeConsentRefused ? 'refused' : 'unavailable');
    }
  };

  return (
    <div className={s.stack} data-home-connector-review="">
      <div className={ds.muted}>
        {review.home} · {review.by}
      </div>
      {review.family ? <strong>{review.family}</strong> : null}
      {review.query ? <strong>{fillWords(w.connector.search, { query: review.query })}</strong> : null}
      {equipment.length === 1 ? <div>{equipment[0]?.name}</div> : null}
      {equipment.length > 1 ? (
        <fieldset className={s.choices} disabled={busy}>
          <legend>{w.connector.chooseEquipment}</legend>
          {equipment.map((item) => (
            <label key={item.id}>
              <input
                type="radio"
                name="equipment"
                checked={choice === item.id}
                onChange={() => pick(item.id)}
              />
              <bdi>{item.name}</bdi>
            </label>
          ))}
        </fieldset>
      ) : null}
      {review.placements.length ? (
        <ul className={s.placements}>
          {review.placements.map(({ device, name, room }) => (
            <li key={device.id}>
              <strong>{device.name}</strong>
              {name ? (
                <div>
                  {w.connector.name} · <bdi>{name}</bdi>
                </div>
              ) : null}
              {room ? (
                <div>
                  {w.connector.room} · <bdi>{room.name}</bdi>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className={ds.muted}>{w.connector.review}</div>
      <div className={s.actions}>
        <Button className={s.action} onClick={close}>
          {w.cancel}
        </Button>
        <Button
          className={s.action}
          variant="primary"
          disabled={busy || !canContinue}
          onClick={() => void confirm()}
        >
          {busy ? w.loading : w.connector.confirm}
        </Button>
      </div>
    </div>
  );
}
