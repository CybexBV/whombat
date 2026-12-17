/**
 * A player or screen step in the web's automation editor (Home API 2.35): which player, what it does, and whether it
 * acts only in the room it is in. An existing step keeps exactly what it says, even for a player Home doesn't list now
 * or an action it no longer offers: the step is shown as it is, said beside it, and never changed by opening it. An
 * input, a station or a remote key is never chosen for the person. Checks and words are `@whombat/client/home-box`'s.
 */
import {
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeMediaActForm,
  type HomeMediaChoice,
  type HomeMediaStepForm,
  homeBlankMediaAct,
  homeMediaKindsFor,
  homeMediaMoved,
  homeMediaPickable,
  homeMediaWords,
  MEDIA_VOLUME_STEP_MAX,
  type MediaActKind,
  type MediaRemoteKey,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { useId } from 'react';
import { cx } from '../../components/cx';
import e from './HomeRuleEditor.module.css';
import { NumberField } from './HomeRuleEditorInputs';

type MW = ReturnType<typeof homeMediaWords>;

/** A list of keys the player offers, with the step's own first when the player no longer lists it. */
export function withOwn<T extends { key: string; name: string }>(
  list: readonly T[],
  own: string | null,
): T[] {
  if (!own || list.some((it) => it.key === own)) return [...list];
  return [{ key: own, name: own } as T, ...list];
}

export function MediaStepFields({
  step,
  onChange,
  choices,
  locale,
}: {
  step: HomeMediaStepForm;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  locale: string | null;
}) {
  const w = homeMediaWords(locale);
  const id = useId();
  const media = choices.media ?? null;
  const pickable = media ? homeMediaPickable(media, step.player) : [];
  const player = step.player && media ? media.player(step.player) : null;
  const kinds = homeMediaKindsFor(player, step.act?.kind ?? null);
  const moved = homeMediaMoved(step, media);
  const roomOf = (room: string) =>
    media?.players.find((p) => p.room === room)?.roomName ??
    choices.rooms.find((r) => r.id === room)?.name ??
    room;
  const setAct = (act: HomeMediaActForm) => onChange({ ...step, act });
  const pick = (key: string) => {
    const next = media?.player(key) ?? null;
    // Another player is a new choice: its action starts empty, and a room kept expected is the new player's.
    onChange({ do: 'media', player: key, act: null, room: step.room !== null && next ? next.room : null });
  };
  return (
    <div className={cx(e.notify, e.wide)} data-home-media-step="">
      <div className={e.nestedRow}>
        <select
          className={cx(e.select, e.wide)}
          aria-label={w.editor.player}
          value={step.player ?? ''}
          aria-invalid={!step.player || undefined}
          onChange={(ev) => pick(ev.target.value)}
        >
          <option value="" disabled>
            {w.editor.pickPlayer}
          </option>
          {step.player && !player ? <option value={step.player}>{step.player}</option> : null}
          {pickable.map((p) => (
            <option key={p.player} value={p.player}>
              {p.roomName ? `${p.name} · ${p.roomName}` : p.name}
            </option>
          ))}
        </select>
        <select
          className={e.select}
          aria-label={w.editor.action}
          value={step.act?.kind ?? ''}
          aria-invalid={!step.act || undefined}
          disabled={!step.player}
          onChange={(ev) => setAct(homeBlankMediaAct(ev.target.value as MediaActKind, player))}
        >
          <option value="" disabled>
            {w.editor.pickAction}
          </option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {w.editor.kind[k]}
            </option>
          ))}
        </select>
      </div>
      {step.act ? (
        <div className={e.nestedRow}>
          <ActFields act={step.act} onChange={setAct} player={player} choices={choices} w={w} />
        </div>
      ) : null}
      {player ? (
        <label className={e.check}>
          <input
            type="checkbox"
            checked={step.room !== null}
            onChange={(ev) => onChange({ ...step, room: ev.target.checked ? player.room : null })}
            aria-describedby={`${id}-room`}
          />
          <span>{fillWords(w.editor.pin, { room: player.roomName ?? roomOf(player.room) })}</span>
        </label>
      ) : null}
      <p id={`${id}-room`} className={e.hint}>
        {step.room !== null
          ? fillWords(w.editor.expects, { room: roomOf(step.room) })
          : step.player
            ? fillWords(w.editor.anywhere, { player: player?.name ?? step.player })
            : ''}
      </p>
      {moved ? (
        <p className={cx(e.hint, e.problem)} role="note" data-home-media-moved="">
          {fillWords(w.editor.moved, {
            player: player?.name ?? step.player ?? '',
            room: roomOf(moved.now),
            expected: roomOf(moved.expected),
          })}
        </p>
      ) : null}
      {step.player && media && !player ? (
        <p className={cx(e.hint, e.problem)} data-home-media-unknown="">
          {w.editor.unknown}
        </p>
      ) : null}
      {media && !pickable.length ? <p className={e.hint}>{w.editor.noPlayers}</p> : null}
      <p className={e.hint}>{w.editor.grantNote}</p>
    </div>
  );
}

/** What a step's action takes (a volume, an input, a station, a key, a move); a scene's step uses it too. */
export function ActFields({
  act,
  onChange,
  player,
  choices,
  w,
}: {
  act: HomeMediaActForm;
  onChange: (act: HomeMediaActForm) => void;
  player: HomeMediaChoice | null;
  choices: HomeEditorChoices;
  w: MW;
}) {
  const may = player?.may ?? null;
  const ceiling = may?.maxVolume ?? 100;
  switch (act.kind) {
    case 'set_volume':
      return (
        <NumberField
          label={w.editor.percent}
          value={act.percent}
          onChange={(percent) => onChange({ ...act, percent })}
          min={0}
          max={ceiling}
          unit="%"
        />
      );
    case 'step_volume':
      return (
        <>
          <select
            className={e.select}
            aria-label={w.editor.kind.step_volume}
            value={act.direction}
            onChange={(ev) => onChange({ ...act, direction: ev.target.value === 'down' ? 'down' : 'up' })}
          >
            <option value="up">{w.editor.up}</option>
            <option value="down">{w.editor.down}</option>
          </select>
          <span className={e.word}>{w.editor.step}</span>
          <NumberField
            label={w.editor.step}
            value={act.stepPct}
            onChange={(stepPct) => onChange({ ...act, stepPct })}
            min={1}
            max={MEDIA_VOLUME_STEP_MAX}
            unit="%"
          />
        </>
      );
    case 'set_mute':
      return (
        <select
          className={e.select}
          aria-label={w.editor.kind.set_mute}
          value={act.muted ? 'muted' : 'unmuted'}
          onChange={(ev) => onChange({ ...act, muted: ev.target.value === 'muted' })}
        >
          <option value="muted">{w.editor.muted}</option>
          <option value="unmuted">{w.editor.unmuted}</option>
        </select>
      );
    case 'display_power':
      return (
        <select
          className={e.select}
          aria-label={w.editor.kind.display_power}
          value={act.on ? 'on' : 'off'}
          onChange={(ev) => onChange({ ...act, on: ev.target.value === 'on' })}
        >
          <option value="on">{w.editor.on}</option>
          <option value="off">{w.editor.off}</option>
        </select>
      );
    case 'select_source':
      return (
        <KeySelect
          label={w.editor.source}
          placeholder={w.editor.pickSource}
          value={act.source}
          options={withOwn(
            (may?.sources ?? []).map((s) => ({ key: s.source, name: s.name })),
            act.source,
          )}
          onChange={(source) => onChange({ ...act, source })}
        />
      );
    case 'tune_radio':
      return (
        <KeySelect
          label={w.editor.preset}
          placeholder={w.editor.pickPreset}
          value={act.preset}
          options={withOwn(
            (may?.presets ?? []).map((p) => ({ key: p.preset, name: p.name })),
            act.preset,
          )}
          onChange={(preset) => onChange({ ...act, preset })}
        />
      );
    case 'remote_action':
      return (
        <KeySelect
          label={w.editor.key}
          placeholder={w.editor.pickKey}
          value={act.key}
          // The step's own key is one of the sixteen fixed keys: it keeps its word even when the player no longer lists it.
          options={[...new Set([...(act.key ? [act.key] : []), ...(may?.keys ?? [])])].map((k) => ({
            key: k,
            name: w.keys[k],
          }))}
          onChange={(key) => onChange({ ...act, key: key as MediaRemoteKey })}
        />
      );
    case 'screen_power':
      return (
        <>
          <select
            className={e.select}
            aria-label={w.editor.move}
            value={act.move}
            onChange={(ev) => {
              const move = ev.target.value as 'deploy' | 'retract' | 'stop';
              // A stop takes no position; a move starts all the way.
              onChange({ kind: 'screen_power', move });
            }}
          >
            <option value="deploy">{w.control.deploy}</option>
            <option value="retract">{w.control.retract}</option>
            <option value="stop">{w.control.stopMove}</option>
          </select>
          {act.move !== 'stop' ? (
            <>
              <label className={e.check}>
                <input
                  type="checkbox"
                  checked={act.positionPct === undefined}
                  onChange={(ev) =>
                    onChange(
                      ev.target.checked
                        ? { kind: 'screen_power', move: act.move }
                        : { kind: 'screen_power', move: act.move, positionPct: null },
                    )
                  }
                />
                <span>{w.editor.allTheWay}</span>
              </label>
              {act.positionPct !== undefined ? (
                <NumberField
                  label={w.editor.position}
                  value={act.positionPct}
                  onChange={(positionPct) => onChange({ ...act, positionPct })}
                  min={0}
                  max={100}
                  unit="%"
                />
              ) : null}
            </>
          ) : null}
        </>
      );
    case 'group_volume':
      return (
        <>
          <KeySelect
            label={w.editor.group}
            placeholder={w.editor.pickGroup}
            value={act.group}
            options={withOwn(
              (choices.media?.groups ?? []).map((g) => ({ key: g.group, name: g.name })),
              act.group,
            )}
            onChange={(group) => onChange({ ...act, group })}
          />
          <NumberField
            label={w.editor.percent}
            value={act.percent}
            onChange={(percent) => onChange({ ...act, percent })}
            min={0}
            max={100}
            unit="%"
          />
        </>
      );
    case 'group_join':
    case 'group_leave':
      return <GroupFields act={act} onChange={onChange} choices={choices} w={w} />;
  }
}

export function KeySelect({
  label,
  placeholder,
  value,
  options,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string | null;
  options: readonly { key: string; name: string }[];
  onChange: (key: string) => void;
}) {
  return (
    <select
      className={cx(e.select, e.wide)}
      aria-label={label}
      value={value ?? ''}
      aria-invalid={!value || undefined}
      onChange={(ev) => onChange(ev.target.value)}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.name}
        </option>
      ))}
    </select>
  );
}

/** Playing together or leaving: who leads, and the players the step names, each a box of its own. */
function GroupFields({
  act,
  onChange,
  choices,
  w,
}: {
  act: Extract<HomeMediaActForm, { kind: 'group_join' | 'group_leave' }>;
  onChange: (act: HomeMediaActForm) => void;
  choices: HomeEditorChoices;
  w: MW;
}) {
  const players = (choices.media?.players ?? []).filter((p) => p.kind !== 'projection_screen');
  const leader = act.kind === 'group_join' ? act.leader : null;
  const leaderRoom = leader ? (choices.media?.player(leader)?.room ?? null) : null;
  const crossRoom = act.kind === 'group_join' && act.crossRoom;
  const offered = players.filter(
    (p) =>
      p.player !== leader &&
      (act.kind === 'group_leave' || crossRoom || leaderRoom === null || p.room === leaderRoom),
  );
  // Every player the step names stays shown, also one Home doesn't list or another room's.
  const shown = [
    ...act.members.filter((m) => !offered.some((p) => p.player === m)).map((m) => ({ player: m, name: m })),
    ...offered.map((p) => ({ player: p.player, name: p.roomName ? `${p.name} · ${p.roomName}` : p.name })),
  ];
  const toggle = (key: string, on: boolean) => {
    const members = on ? [...act.members, key] : act.members.filter((m) => m !== key);
    onChange({ ...act, members });
  };
  return (
    <>
      {act.kind === 'group_join' ? (
        <KeySelect
          label={w.editor.leader}
          placeholder={w.editor.pickLeader}
          value={act.leader}
          options={withOwn(
            players.map((p) => ({ key: p.player, name: p.name })),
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
      {act.kind === 'group_join' ? (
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
