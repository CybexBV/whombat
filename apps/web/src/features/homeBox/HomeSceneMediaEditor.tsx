/**
 * A scene's player and screen steps in the web's scene editor (Home API 2.40, `docs/contracts/home-media.md` “Media in
 * scenes”), and what the editor says of them once saved: whether they wait for an owner's or admin's approval, which
 * automations run them too, and the review and grant (`HomeMediaReviewCard` with `{ scene }`). The form keeps each step
 * exactly as the scene has it; what a person may pick, the order, the limits and every word are `@whombat/client`'s.
 *
 * - Only owners and admins of a Home box at 2.40 put steps in a scene; anyone else reads them with a note who can.
 * - A room's scene offers only that room's players and never lets players of other rooms join; the whole home's pins
 *   each step to the room its player is in when it's chosen.
 * - A Home box at 2.35 to 2.39 has players but scenes can't use them yet: the editor says it needs an update.
 */

import {
  type HomeEditorChoices,
  type HomeFormProblem,
  type HomeMediaActForm,
  type HomeMediaChoice,
  type HomeMediaChoices,
  type HomeMediaNames,
  type HomeSceneForm,
  type HomeSceneMediaAccess,
  type HomeSceneMediaStepForm,
  type HomeSceneMediaWhy,
  type HomeSceneRow,
  type HomeViewOptions,
  homeBlankSceneMediaAct,
  homeBlankSceneMediaStep,
  homeFormProblemsAt,
  homeMediaActInput,
  homeMediaActText,
  homeMediaSceneWords,
  homeMediaSpoken,
  homeMediaWords,
  homeSceneJoinChoices,
  homeSceneMediaKinds,
  homeSceneMediaMayAdd,
  homeSceneMediaMove,
  homeSceneMediaNotes,
  homeSceneMediaPick,
  homeSceneMediaPlayers,
  homeSceneMediaProblemText,
  type MediaActKind,
  SCENE_MEDIA_STEPS_MAX,
} from '@whombat/client/home-box';
import { fillWords, homeMediaAccess, type MediaSubject } from '@whombat/client/home-box-app';
import { useHomeScenes } from '@whombat/client/home-box-app/react';
import { ArrowDown, ArrowUp, Check, Info, Plus, Speaker, TriangleAlert, X } from 'lucide-react';
import { type Dispatch, type SetStateAction, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { HomeMediaReviewCard } from './HomeMediaGrant';
import e from './HomeRuleEditor.module.css';
import { EditorSelect, IconAct } from './HomeRuleEditorInputs';
import { ActFields, KeySelect, withOwn } from './HomeRuleEditorMedia';
import x from './HomeRules.module.css';
import { useSceneMediaNames } from './HomeSceneMedia';
import sm from './HomeSceneMediaEditor.module.css';
import styles from './HomeSection.module.css';
import { useHomeCamerasPlace } from './HouseholdCameras';

/* The steps in the form ------------------------------------------------------------------------------------------ */

/**
 * The editor's Players and screens: each step with its player, what it does and the room it is pinned to, moved up or
 * down and removed, up to eight. Nothing at all below 2.35; at 2.35 to 2.39 only that the Home box needs an update.
 */
export function SceneMediaStepsEditor({
  form,
  setForm,
  problems,
  choices,
  access,
  minor,
  roomName,
  o,
}: {
  form: HomeSceneForm;
  setForm: Dispatch<SetStateAction<HomeSceneForm>>;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  access: HomeSceneMediaAccess;
  minor: number | null;
  roomName: string | null;
  o: HomeViewOptions;
}) {
  const w = homeMediaSceneWords(o.locale);
  const titleId = useId();
  const media = choices.media ?? null;
  const steps = form.media ?? [];
  const sceneRoom = form.room;
  if (access.view === 'older') {
    // A Home box with players that can't put them in scenes yet says so once; one without players says nothing.
    if (!homeMediaSpoken(minor) || !media?.players.length) return null;
    return (
      <p className={cx(x.note, sm.older)} data-home-scene-media="older">
        <Icon icon={Info} size={15} />
        <span>{w.editor.older}</span>
      </p>
    );
  }
  const offered = media ? homeSceneMediaPlayers(media, sceneRoom, null) : [];
  const listProblem = problems.find((p) => p.at === 'media' && p.media);
  const set = (next: HomeSceneMediaStepForm[]) => setForm((f) => ({ ...f, media: next }));
  const at = (i: number, step: HomeSceneMediaStepForm) => set(steps.map((s, n) => (n === i ? step : s)));
  return (
    <section
      className={cx(styles.card, sm.card)}
      aria-labelledby={titleId}
      data-home-scene-media={access.edit ? 'edit' : 'read'}
    >
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Speaker} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={titleId}>{w.editor.title}</h3>
          <small>{fillWords(w.editor.sub, { max: String(SCENE_MEDIA_STEPS_MAX) })}</small>
        </div>
      </div>
      <p className={cx(e.hint, sm.where)}>
        {sceneRoom
          ? fillWords(w.editor.inRoom, {
              room: roomName ?? roomOf(sceneRoom, media, choices) ?? w.editor.savedRoom,
            })
          : w.editor.wholeHome}
      </p>
      {steps.length === 0 ? <p className={e.none}>{w.editor.none}</p> : null}
      {access.edit ? (
        steps.length ? (
          <ol className={sm.list}>
            {steps.map((step, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id; its place in the order is what it is.
              <li key={i} className={e.part} data-home-scene-media-step={i}>
                <div className={e.partHead}>
                  <b className={sm.stepTitle}>{fillWords(w.editor.step, { n: String(i + 1) })}</b>
                  {step.room ? (
                    <span className={e.hint}>
                      {fillWords(w.editor.pinned, {
                        room: roomOf(step.room, media, choices) ?? w.editor.savedRoom,
                      })}
                    </span>
                  ) : null}
                  <span className={e.acts}>
                    <IconAct
                      icon={ArrowUp}
                      label={fillWords(w.editor.moveUp, { n: String(i + 1) })}
                      onClick={() => set(homeSceneMediaMove(steps, i, i - 1))}
                      disabled={i === 0}
                    />
                    <IconAct
                      icon={ArrowDown}
                      label={fillWords(w.editor.moveDown, { n: String(i + 1) })}
                      onClick={() => set(homeSceneMediaMove(steps, i, i + 1))}
                      disabled={i === steps.length - 1}
                    />
                    <IconAct
                      icon={X}
                      label={fillWords(w.editor.remove, { n: String(i + 1) })}
                      onClick={() => set(steps.filter((_, n) => n !== i))}
                    />
                  </span>
                </div>
                <SceneStepFields
                  step={step}
                  onChange={(next) => at(i, next)}
                  choices={choices}
                  sceneRoom={sceneRoom}
                  problem={stepProblem(problems, i)}
                  o={o}
                />
              </li>
            ))}
          </ol>
        ) : null
      ) : (
        <SceneStepsRead steps={steps} choices={choices} o={o} />
      )}
      {listProblem?.media ? (
        <p className={cx(e.problem, sm.pad)} role="alert">
          {homeSceneMediaProblemText(listProblem.media, o)}
        </p>
      ) : null}
      <div className={e.foot}>
        {access.edit ? (
          homeSceneMediaMayAdd(steps) ? (
            offered.length ? (
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={() => set([...steps, homeBlankSceneMediaStep(sceneRoom)])}
                data-home-scene-media-add=""
              >
                <Icon icon={Plus} size={16} />
                {w.editor.add}
              </button>
            ) : (
              <span className={e.hint}>
                {sceneRoom
                  ? fillWords(w.editor.noPlayersRoom, {
                      room: roomName ?? roomOf(sceneRoom, media, choices) ?? w.editor.savedRoom,
                    })
                  : w.editor.noPlayers}
              </span>
            )
          ) : (
            <span className={e.hint}>{fillWords(w.editor.full, { max: String(SCENE_MEDIA_STEPS_MAX) })}</span>
          )
        ) : (
          <span className={e.hint}>{w.editor.member}</span>
        )}
      </div>
      {access.edit && steps.length ? <p className={cx(e.hint, sm.pad)}>{w.editor.grantNote}</p> : null}
    </section>
  );
}

/** The first problem of step `i`, as the scene's own reason. */
function stepProblem(problems: readonly HomeFormProblem[], i: number): HomeSceneMediaWhy | null {
  return homeFormProblemsAt(problems, `media.${i}`).find((p) => p.media)?.media ?? null;
}

function roomOf(room: string, media: HomeMediaChoices | null, choices: HomeEditorChoices): string | null {
  return (
    media?.players.find((p) => p.room === room)?.roomName ??
    choices.rooms.find((r) => r.id === room)?.name ??
    null
  );
}

/** The names a step's words use, from what the editor lists. */
function namesOf(choices: HomeEditorChoices): HomeMediaNames {
  const media = choices.media ?? null;
  return {
    player: (key) => media?.player(key)?.name ?? null,
    room: (id) => choices.rooms.find((r) => r.id === id)?.name ?? null,
    source: (player, key) => media?.player(player)?.may?.sources.find((s) => s.source === key)?.name ?? null,
    preset: (player, key) => media?.player(player)?.may?.presets.find((p) => p.preset === key)?.name ?? null,
    group: (key) => media?.groups.find((g) => g.group === key)?.name ?? null,
  };
}

/** For someone who may not change them: each step in words, in order. */
function SceneStepsRead({
  steps,
  choices,
  o,
}: {
  steps: readonly HomeSceneMediaStepForm[];
  choices: HomeEditorChoices;
  o: HomeViewOptions;
}) {
  const names = namesOf(choices);
  if (!steps.length) return null;
  return (
    <ol className={cx(sm.read, sm.pad)}>
      {steps.map((s, i) => {
        const read = homeMediaActInput(s.act);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id; its place in the order is what it is.
          <li key={i}>
            {'act' in read && s.player ? homeMediaActText(s.player, read.act, names, o) : (s.player ?? '')}
          </li>
        );
      })}
    </ol>
  );
}

/** One step: which player (only those the scene may use), what it does, and its action's own fields. */
function SceneStepFields({
  step,
  onChange,
  choices,
  sceneRoom,
  problem,
  o,
}: {
  step: HomeSceneMediaStepForm;
  onChange: (step: HomeSceneMediaStepForm) => void;
  choices: HomeEditorChoices;
  sceneRoom: string | null;
  problem: HomeSceneMediaWhy | null;
  o: HomeViewOptions;
}) {
  const w = homeMediaWords(o.locale);
  const id = useId();
  const media = choices.media ?? null;
  const pickable = media ? homeSceneMediaPlayers(media, sceneRoom, step.player) : [];
  const player = step.player && media ? media.player(step.player) : null;
  const kinds = homeSceneMediaKinds(player, step.act?.kind ?? null);
  const setAct = (act: HomeMediaActForm) => onChange({ ...step, act });
  const pick = (key: string) => {
    const chosen = media?.player(key);
    if (chosen) onChange(homeSceneMediaPick(step, chosen, sceneRoom));
  };
  return (
    <div className={cx(e.notify, e.wide, sm.fields)} data-home-scene-media-fields="">
      <div className={e.nestedRow}>
        <EditorSelect
          wide
          aria-label={w.editor.player}
          aria-describedby={problem ? `${id}-problem` : undefined}
          value={step.player ?? ''}
          aria-invalid={!step.player || problem === 'pick_player' || problem === 'moved' || undefined}
          onChange={(ev) => pick(ev.target.value)}
          data-home-scene-media-player=""
        >
          <option value="" disabled>
            {w.editor.pickPlayer}
          </option>
          {step.player && !player ? <option value={step.player}>{step.player}</option> : null}
          {pickable.map((p) => (
            <option key={p.player} value={p.player}>
              {p.roomName && sceneRoom === null ? `${p.name} · ${p.roomName}` : p.name}
            </option>
          ))}
        </EditorSelect>
        <EditorSelect
          aria-label={w.editor.action}
          value={step.act?.kind ?? ''}
          aria-invalid={!step.act || undefined}
          disabled={!step.player}
          onChange={(ev) => setAct(homeBlankSceneMediaAct(ev.target.value as MediaActKind, player))}
          data-home-scene-media-action=""
        >
          <option value="" disabled>
            {w.editor.pickAction}
          </option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {w.editor.kind[k]}
            </option>
          ))}
        </EditorSelect>
      </div>
      {step.act ? (
        <div className={e.nestedRow}>
          {step.act.kind === 'group_join' || step.act.kind === 'group_leave' ? (
            <SceneGroupFields act={step.act} onChange={setAct} choices={media} sceneRoom={sceneRoom} w={w} />
          ) : (
            <ActFields act={step.act} onChange={setAct} player={player} choices={choices} w={w} />
          )}
        </div>
      ) : null}
      {problem ? (
        <p id={`${id}-problem`} className={e.problem} data-home-scene-media-problem={problem}>
          {homeSceneMediaProblemText(problem, o)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Playing together or leaving, in a scene: a room's scene offers only its own room's players and never lets players of
 * other rooms join; the whole home's offers any room's, and joining across rooms is the person's own explicit choice.
 */
function SceneGroupFields({
  act,
  onChange,
  choices,
  sceneRoom,
  w,
}: {
  act: Extract<HomeMediaActForm, { kind: 'group_join' | 'group_leave' }>;
  onChange: (act: HomeMediaActForm) => void;
  choices: HomeMediaChoices | null;
  sceneRoom: string | null;
  w: ReturnType<typeof homeMediaWords>;
}) {
  const leader = act.kind === 'group_join' ? act.leader : null;
  const offered: HomeMediaChoice[] = choices ? homeSceneJoinChoices(leader, choices, sceneRoom) : [];
  // Every player the step names stays shown, also one Home doesn't list now.
  const shown = [
    ...act.members.filter((p) => !offered.some((o) => o.player === p)).map((p) => ({ player: p, name: p })),
    ...offered.map((p) => ({
      player: p.player,
      name: p.roomName && sceneRoom === null ? `${p.name} · ${p.roomName}` : p.name,
    })),
  ];
  const leaders = (choices?.players ?? []).filter(
    (p) => p.kind !== 'projection_screen' && (sceneRoom === null || p.room === sceneRoom),
  );
  const toggle = (key: string, on: boolean) =>
    onChange({ ...act, members: on ? [...act.members, key] : act.members.filter((m) => m !== key) });
  return (
    <>
      {act.kind === 'group_join' ? (
        <KeySelect
          label={w.editor.leader}
          placeholder={w.editor.pickLeader}
          value={act.leader}
          options={withOwn(
            leaders.map((p) => ({ key: p.player, name: p.name })),
            act.leader,
          )}
          onChange={(key) => onChange({ ...act, leader: key, members: act.members.filter((m) => m !== key) })}
        />
      ) : null}
      <fieldset className={cx(e.check, e.wide)} aria-invalid={!act.members.length || undefined}>
        <legend className={e.word}>{w.editor.members}</legend>
        {shown.map((p) => (
          <label key={p.player} className={e.check}>
            <input
              type="checkbox"
              checked={act.members.includes(p.player)}
              onChange={(ev) => toggle(p.player, ev.target.checked)}
            />
            <span>{p.name}</span>
          </label>
        ))}
      </fieldset>
      {act.kind === 'group_join' && sceneRoom === null ? (
        <label className={e.check}>
          <input
            type="checkbox"
            checked={act.crossRoom}
            onChange={(ev) => onChange({ ...act, crossRoom: ev.target.checked })}
          />
          <span>{w.editor.crossRoom}</span>
        </label>
      ) : null}
    </>
  );
}

/* After saving --------------------------------------------------------------------------------------------------- */

/**
 * What a saved scene with player steps says beside them: that they wait for approval (or are approved), which
 * automations run them too, and for owners and admins the review and grant, opened here (`open`) or from Review.
 */
export function SceneMediaNotes({
  row,
  minor,
  role,
  o,
  open: openFirst = false,
}: {
  row: Pick<HomeSceneRow, 'scene' | 'room' | 'media' | 'usedBy'>;
  minor: number | null;
  role: Parameters<typeof homeSceneMediaNotes>[1]['role'];
  o: HomeViewOptions;
  open?: boolean;
}) {
  const here = useHomeBoxHere();
  const w = homeMediaSceneWords(o.locale);
  // The freshest row: a grant given here reads the scenes again, and the row then says the steps are approved.
  const rows = useHomeScenes(here?.app ?? null, row.room, here !== null && !!row.media);
  const fresh = rows.data?.find((s) => s.scene === row.scene) ?? row;
  const notes = homeSceneMediaNotes(fresh, { minor, role }, o);
  const [open, setOpen] = useState(openFirst);
  const reviewId = useId();
  if (!fresh.media || (!notes.waits && !notes.granted && !notes.usedBy)) return null;
  return (
    <div className={sm.notes} data-home-scene-media-notes={fresh.media.granted ? 'granted' : 'waits'}>
      {notes.waits ? (
        <p className={cx(x.note, sm.note)} data-home-scene-media-waits="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{notes.waits}</span>
        </p>
      ) : null}
      {notes.granted ? (
        <p className={cx(x.note, sm.note, sm.okNote)} data-home-scene-media-granted="">
          <Icon icon={Check} size={15} />
          <span>{notes.granted}</span>
        </p>
      ) : null}
      {notes.usedBy ? (
        <p className={cx(x.note, sm.note, sm.quietNote)} data-home-scene-media-used="">
          <Icon icon={Info} size={15} />
          <span>{notes.usedBy}</span>
        </p>
      ) : null}
      {notes.review && !openFirst ? (
        <button
          type="button"
          className={cx(styles.btn, styles.small, sm.review)}
          aria-expanded={open}
          aria-controls={reviewId}
          onClick={() => setOpen((on) => !on)}
          data-home-scene-media-review=""
        >
          <Icon icon={Speaker} size={14} />
          {w.saved.review}
        </button>
      ) : null}
      <div id={reviewId}>{notes.review && open ? <SceneMediaReview scene={fresh.scene} o={o} /> : null}</div>
    </div>
  );
}

/** The scene's review and grant: the automation's card, about the scene, kept to this Home box and session. */
function SceneMediaReview({ scene, o }: { scene: string; o: HomeViewOptions }) {
  const place = useHomeCamerasPlace();
  const names = useSceneMediaNames(place !== null);
  const subject = useMemo((): MediaSubject => ({ scene }), [scene]);
  if (!place?.app) return null;
  const access = homeMediaAccess(place.version, {
    role: place.role,
    route: place.route,
    connected: place.connected,
  });
  if (access.view !== 'shown' || !access.review) return null;
  return (
    <HomeMediaReviewCard
      key={`${place.box}|${place.session ?? ''}|${scene}`}
      app={place.app}
      box={place.box}
      subject={subject}
      access={access}
      body={null}
      names={names}
      o={o}
      session={place.session}
    />
  );
}
