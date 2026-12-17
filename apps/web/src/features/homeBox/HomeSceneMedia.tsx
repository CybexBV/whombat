/**
 * Scenes with player and screen steps on the web (Home API 2.39, `docs/contracts/home-media.md` “Media in scenes”): the
 * question a press asks first, how each step of a press went, and what a scene's button says of its steps to screen
 * readers. Every scene button on the web uses these: a room's and the whole home's (`HomeRules.tsx`), a favourite on
 * Home (`HomeQuick.tsx`) and on a dashboard (`EverydayWidgets.tsx`), and a dashboard's scenes (`dashboardSections.tsx`).
 * The words, the press and its yes are `@whombat/client`'s; nothing here decides what a press sends.
 *
 * - The question is a real modal dialog: focus starts on Cancel, Escape and a click outside cancel, and focus goes back
 *   to the button that asked. The steps that ask are marked with words, never by colour alone.
 * - The wall screen is shared: its taps never ask and never send a yes (`HomeWall.tsx` passes no press options).
 */

import * as Dialog from '@radix-ui/react-dialog';
import {
  type HomeMediaNames,
  type HomeSceneRow,
  type HomeViewOptions,
  homeMediaNames,
  homeMediaScenesSpoken,
  homeMediaSceneWords,
  homeSceneAskView,
  homeSceneLine,
  homeSceneMediaBadge,
  homeSceneMediaMissed,
  homeSceneMediaOutcomes,
  homeSceneMediaPlayersText,
  type SceneMediaOutcome,
  type SceneMediaStep,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { fillWords, type HomeAppApi } from '@whombat/client/home-box-app';
import {
  type HomeFavouritePress,
  type HomeSceneAnswer,
  type HomeSceneAsk,
  type HomeScenePressOptions,
  useHomeMedia,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import { Check, CircleAlert, CircleHelp, Hand, Speaker, TriangleAlert } from 'lucide-react';
import { useCallback, useId, useMemo, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import m from './HomeSceneMedia.module.css';

/* Who presses ---------------------------------------------------------------------------------------------------- */

/**
 * What a scene press needs of the open Home box: the minor its session speaks (a press asks only from 2.39), the box,
 * and who is in which session (person, role and route), so another person, role or route drops an open question and
 * its yes. While the session isn't open nothing asks: the minor is the last one heard and the session is gone.
 */
export function useHomeScenePressOptions(): HomeScenePressOptions {
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' ? here.state : null;
  const version = open?.api ?? here?.version ?? null;
  const minor = version?.major === 2 ? version.minor : null;
  const session = open ? `${open.you.person}|${open.you.role}|${open.route}` : null;
  const box = here?.box ?? null;
  return useMemo(() => ({ minor, box, session }), [minor, box, session]);
}

/**
 * The players' names, inputs and stations for a scene's question and outcomes, as the Home box lists them to this
 * person (the players' read, shared with Home's players card), with the rooms by name. `named` are names a press already
 * read (a favourite's or a dashboard's), used where the list has none. Nothing is read while `enabled` is false.
 */
export function useSceneMediaNames(
  enabled: boolean,
  named?: Readonly<Record<string, string>> | null,
): HomeMediaNames {
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' ? here.state : null;
  const media = useHomeMedia(here?.app ?? null, {
    version: open?.api ?? here?.version ?? null,
    role: here?.role ?? null,
    route: open?.route ?? null,
    connected: open !== null,
    enabled,
  });
  const overview = useHomeOverview(useHomeApi(), enabled);
  const floors = overview.data?.floors;
  return useMemo(() => {
    const rooms = new Map((floors ?? []).flatMap((f) => f.rooms.map((r) => [r.id, r.name] as const)));
    const listed = homeMediaNames(media.rows ?? [], media.groups, (id) => rooms.get(id) ?? null);
    return { ...listed, player: (key) => listed.player(key) ?? named?.[key] ?? null };
  }, [media.rows, media.groups, floors, named]);
}

/* A scene's button ----------------------------------------------------------------------------------------------- */

/**
 * The mark on a scene's button when it has player steps: a speaker, and for screen readers (and as a tooltip) whether
 * it asks first and whether the steps wait for approval. The button names it with `aria-describedby={id}`.
 */
export function SceneMediaMark({
  id,
  row,
  o,
}: {
  id: string;
  row: Pick<HomeSceneRow, 'media'> | null | undefined;
  o: HomeViewOptions;
}) {
  const badge = homeSceneMediaBadge(row, o);
  if (!badge.media || !badge.label) return null;
  return (
    <span className={m.mark} title={badge.label} data-home-scene-media={badge.asks ? 'asks' : 'plays'}>
      <Icon icon={badge.asks ? Hand : Speaker} size={14} />
      <span id={id} className={m.srOnly}>
        {badge.label}
      </span>
    </span>
  );
}

/**
 * From 2.39, a scene's row by its id as the scenes' list has it, for the mark on a favourite's or a dashboard's button
 * (`enabled` while one shows a scene). Null below 2.39 and until the list is read.
 */
export function useSceneMediaRows(
  app: HomeAppApi | null,
  enabled: boolean,
): (scene: string) => HomeSceneRow | null {
  const spoken = homeMediaScenesSpoken(useHomeScenePressOptions().minor);
  const rows = useHomeScenes(app, undefined, enabled && spoken);
  const data = spoken ? rows.data : undefined;
  return useCallback((scene: string) => data?.find((s) => s.scene === scene) ?? null, [data]);
}

/**
 * Beside an automation's step that applies a scene with player steps: that it plays on players and screens too, and
 * whether those steps still wait for approval. An automation never asks first: a step on a player that asks the person
 * doesn't go when the automation runs it.
 */
export function SceneStepMediaHint({
  app,
  scene,
  o,
  className,
}: {
  app: HomeAppApi | null;
  scene: string;
  o: HomeViewOptions;
  className?: string | undefined;
}) {
  const row = useSceneMediaRows(app, true)(scene);
  if (!row?.media) return null;
  const w = homeMediaSceneWords(o.locale).button;
  return (
    <span
      className={cx(m.hint, className)}
      data-home-scene-step-media={row.media.granted ? 'granted' : 'waits'}
    >
      <Icon icon={Speaker} size={13} />
      {[w.media, ...(row.media.granted ? [] : [w.waits])].join(' · ')}
    </span>
  );
}

/** The id a scene's mark takes inside one list of buttons (`list` from `useId`). */
export const sceneMarkId = (list: string, scene: string) => `${list}-${scene}-media`;

/* The question --------------------------------------------------------------------------------------------------- */

/**
 * The question before a press of a scene whose player steps ask this person: the steps that ask, then the whole scene
 * in order with those marked, and Yes, all of it · Without these steps · Cancel. A yes counts for this press only. When
 * the steps changed while it was open, it says so and shows them again before a yes counts.
 */
export function SceneAskDialog({
  ask,
  answer,
  names,
  o,
}: {
  ask: HomeSceneAsk | null;
  answer: (a: HomeSceneAnswer) => Promise<void>;
  names: HomeMediaNames;
  o: HomeViewOptions;
}) {
  const w = homeMediaSceneWords(o.locale);
  const view = ask ? homeSceneAskView(ask, names, o) : null;
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const leadId = useId();
  const asking = view?.steps.filter((s) => s.asks) ?? [];
  const where = (room: string | null) => (room ? fillWords(w.editor.pinned, { room }) : null);
  return (
    <Dialog.Root open={view !== null} onOpenChange={(next) => (next ? null : void answer('cancel'))}>
      <Dialog.Portal>
        <Dialog.Overlay className={m.overlay}>
          <Dialog.Content
            className={m.dialog}
            aria-describedby={leadId}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              cancel.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (opener.current?.isConnected) opener.current.focus();
              opener.current = null;
            }}
            data-home-scene-ask={ask?.scene ?? ''}
          >
            {view ? (
              <>
                <Dialog.Title className={m.title}>{view.title}</Dialog.Title>
                {view.changed ? (
                  <p className={m.changed} role="alert" data-home-scene-ask-changed="">
                    <Icon icon={CircleAlert} size={16} />
                    <span>{view.changed}</span>
                  </p>
                ) : null}
                <p id={leadId} className={m.lead}>
                  {view.lead}
                </p>
                <ul className={m.asking} data-home-scene-ask-asking="">
                  {asking.map((s) => (
                    <li key={s.index} className={m.askingStep}>
                      <Icon icon={Hand} size={16} />
                      <span>
                        <b>{s.text}</b>
                        {s.roomName ? <small>{where(s.roomName)}</small> : null}
                      </span>
                    </li>
                  ))}
                </ul>
                <section className={m.whole} aria-label={w.ask.all}>
                  <h3 className={m.wholeTitle}>{w.ask.all}</h3>
                  <ol className={m.steps}>
                    {view.steps.map((s) => (
                      <li
                        key={s.index}
                        className={cx(m.step, s.asks && m.stepAsks)}
                        data-home-scene-ask-step={s.index}
                        data-asks={s.asks ? 'true' : 'false'}
                      >
                        <span className={m.stepText}>
                          {s.text}
                          {s.roomName ? <small>{where(s.roomName)}</small> : null}
                        </span>
                        {s.asks ? <span className={m.tag}>{w.button.asks}</span> : null}
                      </li>
                    ))}
                  </ol>
                </section>
                <p className={m.once}>{view.once}</p>
                <div className={m.acts}>
                  <button
                    ref={cancel}
                    type="button"
                    className={m.btn}
                    onClick={() => void answer('cancel')}
                    data-home-scene-ask-answer="cancel"
                  >
                    {view.cancel}
                  </button>
                  <button
                    type="button"
                    className={m.btn}
                    onClick={() => void answer('without')}
                    data-home-scene-ask-answer="without"
                  >
                    {view.without}
                  </button>
                  <button
                    type="button"
                    className={cx(m.btn, m.yes)}
                    onClick={() => void answer('yes')}
                    data-home-scene-ask-answer="yes"
                  >
                    {view.yes}
                  </button>
                </div>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* How a press went ----------------------------------------------------------------------------------------------- */

const TONE_ICON = { ok: Check, warn: CircleHelp, bad: CircleAlert } as const;

/**
 * Each player step of a press in order, in words: done, on its way, not done with its reason, didn't work, or may have
 * acted. `dusk` draws it in a room's dusk header. Nothing without player outcomes.
 */
export function SceneMediaOutcomes({
  media,
  steps,
  names,
  o,
  dusk = false,
}: {
  media: readonly SceneMediaOutcome[] | null | undefined;
  steps: readonly SceneMediaStep[] | null | undefined;
  names: HomeMediaNames;
  o: HomeViewOptions;
  dusk?: boolean;
}) {
  const list = homeSceneMediaOutcomes(media, steps, names, o);
  if (!list.length) return null;
  return (
    <ol
      className={cx(m.outcomes, dusk && m.dusk)}
      aria-label={homeMediaSceneWords(o.locale).editor.title}
      data-home-scene-outcomes=""
    >
      {list.map((it) => (
        <li key={it.index} className={cx(m.outcome, m[it.tone])} data-home-scene-outcome={it.status}>
          <Icon icon={TONE_ICON[it.tone]} size={14} />
          <span className={m.outcomeText}>{it.text}</span>
          <span className={m.outcomeStatus}>{it.statusText}</span>
        </li>
      ))}
    </ol>
  );
}

/* A favourite's scene that went partly --------------------------------------------------------------------------- */

/** A favourite's press of a scene whose player steps didn't all go: its output, steps and the players' names. */
export type ScenePartly = Pick<
  Extract<HomeFavouritePress, { state: 'partly' }>,
  'output' | 'steps' | 'names'
>;

/**
 * The few words a favourite's tile shows instead of “Applied” when its scene's player steps didn't all go: the first
 * player that didn't (or may have acted), the rest counted. The note under the tiles says the whole of it.
 */
export function scenePartlyShort(partly: ScenePartly, o: HomeViewOptions): string {
  const w = homeMediaSceneWords(o.locale).line;
  const missed = homeSceneMediaMissed(partly.output.media);
  const name = (player: string) => partly.names[player] ?? null;
  const players = missed.notDone.length ? missed.notDone : missed.unsure;
  const text = homeSceneMediaPlayersText(players, name, { ...o, most: 1 });
  return fillWords(missed.notDone.length ? w.alsoNot : w.alsoUnsure, { players: text });
}

/**
 * Under a favourites' grid: what a scene's press that went partly did, as the room's line says it, and each player
 * step's outcome. The line is in a polite live region; the steps follow it.
 */
export function ScenePartlyNote({
  name,
  partly,
  o,
  className,
}: {
  name: string;
  partly: ScenePartly | null;
  o: HomeViewOptions;
  className?: string | undefined;
}) {
  const names = useSceneMediaNames(partly !== null, partly?.names ?? null);
  const line = partly ? homeSceneLine(name, partly.output, { ...o, player: names.player }) : null;
  return (
    <div className={cx(m.partly, className)} data-home-scene-partly={partly ? '' : undefined}>
      <div aria-live="polite">
        {line ? (
          <p className={m.partlyLine}>
            <Icon icon={TriangleAlert} size={15} />
            <span>{line.text}</span>
          </p>
        ) : null}
      </div>
      {partly ? (
        <SceneMediaOutcomes media={partly.output.media} steps={partly.steps} names={names} o={o} />
      ) : null}
    </div>
  );
}
