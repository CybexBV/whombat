/**
 * A player or screen step in the phone's automation editor (Home API 2.35): which player, what it does, and whether it
 * acts only in the room it is in. An existing step keeps exactly what it says, even for a player Home doesn't list now
 * or an action it no longer offers: the step is shown as it is, said under it, and never changed by opening it. An
 * input, a station or a remote key is never chosen for the person. Checks and words are `@whombat/client/home-box`'s.
 * A scene's player steps (2.39, `HomeSceneMediaEditor.tsx`) use the same rows for what a step does.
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
  homeSceneJoinChoices,
  MEDIA_VOLUME_STEP_MAX,
  type MediaActKind,
  type MediaRemoteKey,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { PickerRow } from '../../ui/pickerRow';
import { Choice, Hint, menu, NumberRow, TogglesRow } from './HomeRuleEditorInputs';

type MW = ReturnType<typeof homeMediaWords>;

/** A list of keys the player offers, with the step's own first when the player no longer lists it. */
export function withOwn(list: readonly { id: string; title: string }[], own: string | null) {
  if (!own || list.some((it) => it.id === own)) return [...list];
  return [{ id: own, title: own }, ...list];
}

/** A choice of keys as a row opening the app's menu; nothing shows as chosen until the person picks. */
export function KeyRow({
  label,
  placeholder,
  value,
  items,
  onPick,
}: {
  label: string;
  placeholder: string;
  value: string | null;
  items: readonly { id: string; title: string }[];
  onPick: (id: string) => void;
}) {
  const shown = items.find((i) => i.id === value)?.title ?? placeholder;
  return (
    <PickerRow
      label={label}
      value={shown}
      spoken={`${label}: ${shown}`}
      menu={menu([items.map((i) => ({ id: i.id, title: i.title, checked: i.id === value }))], label)}
      onPick={onPick}
      last
    />
  );
}

export function MediaStepRows({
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
  const theme = useTheme();
  const w = homeMediaWords(locale);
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
  const players = withOwn(
    pickable.map((p) => ({ id: p.player, title: p.roomName ? `${p.name} · ${p.roomName}` : p.name })),
    step.player,
  );
  return (
    <>
      {media && !pickable.length && !step.player ? <Hint text={w.editor.noPlayers} /> : null}
      <KeyRow
        label={w.editor.player}
        placeholder={w.editor.pickPlayer}
        value={step.player}
        items={players}
        onPick={pick}
      />
      {step.player ? (
        <KeyRow
          label={w.editor.action}
          placeholder={w.editor.pickAction}
          value={step.act?.kind ?? null}
          items={kinds.map((k) => ({ id: k, title: w.editor.kind[k] }))}
          onPick={(k) => setAct(homeBlankMediaAct(k as MediaActKind, player))}
        />
      ) : null}
      {step.act ? <ActRows act={step.act} onChange={setAct} player={player} choices={choices} w={w} /> : null}
      {player ? (
        <TogglesRow
          label={fillWords(w.editor.pin, { room: player.roomName ?? roomOf(player.room) })}
          items={[
            { id: 'pin', title: fillWords(w.editor.pin, { room: player.roomName ?? roomOf(player.room) }) },
          ]}
          on={step.room !== null ? ['pin'] : []}
          onToggle={() => onChange({ ...step, room: step.room !== null ? null : player.room })}
        />
      ) : null}
      {step.room !== null ? (
        <Hint text={fillWords(w.editor.expects, { room: roomOf(step.room) })} />
      ) : step.player ? (
        <Hint text={fillWords(w.editor.anywhere, { player: player?.name ?? step.player })} />
      ) : null}
      {moved ? (
        <Text
          size={13}
          lh={1.45}
          color={theme.colors.warnText}
          style={{ paddingHorizontal: 16, paddingVertical: 4 }}
          testID="home-media-moved"
        >
          {fillWords(w.editor.moved, {
            player: player?.name ?? step.player ?? '',
            room: roomOf(moved.now),
            expected: roomOf(moved.expected),
          })}
        </Text>
      ) : null}
      {step.player && media && !player ? (
        <Text
          size={13}
          lh={1.45}
          color={theme.colors.warnText}
          style={{ paddingHorizontal: 16, paddingVertical: 4 }}
          testID="home-media-unknown"
        >
          {w.editor.unknown}
        </Text>
      ) : null}
      <Hint text={w.editor.grantNote} />
    </>
  );
}

/**
 * What a step does, by its kind. `scene` for a scene's step: a room's scene (its room) lets only that room's players
 * lead or join, and never offers joining other rooms; the whole home's (null) joins as an automation's step does.
 */
export function ActRows({
  act,
  onChange,
  player,
  choices,
  w,
  scene,
}: {
  act: HomeMediaActForm;
  onChange: (act: HomeMediaActForm) => void;
  player: HomeMediaChoice | null;
  choices: HomeEditorChoices;
  w: MW;
  scene?: { room: string | null };
}) {
  const may = player?.may ?? null;
  const ceiling = may?.maxVolume ?? 100;
  switch (act.kind) {
    case 'set_volume':
      return (
        <NumberRow
          label={w.editor.percent}
          value={act.percent}
          onChange={(percent) => onChange({ ...act, percent })}
          unit="%"
          hint={fillWords(w.control.ceiling, { max: String(ceiling) })}
        />
      );
    case 'step_volume':
      return (
        <>
          <Choice
            label={w.editor.kind.step_volume}
            value={act.direction}
            items={[
              { id: 'up', title: w.editor.up },
              { id: 'down', title: w.editor.down },
            ]}
            onPick={(direction) => onChange({ ...act, direction })}
          />
          <NumberRow
            label={w.editor.step}
            value={act.stepPct}
            onChange={(stepPct) => onChange({ ...act, stepPct })}
            unit="%"
            hint={`1–${MEDIA_VOLUME_STEP_MAX}`}
          />
        </>
      );
    case 'set_mute':
      return (
        <Choice
          label={w.editor.kind.set_mute}
          value={act.muted ? 'muted' : 'unmuted'}
          items={[
            { id: 'muted', title: w.editor.muted },
            { id: 'unmuted', title: w.editor.unmuted },
          ]}
          onPick={(k) => onChange({ ...act, muted: k === 'muted' })}
        />
      );
    case 'display_power':
      return (
        <Choice
          label={w.editor.kind.display_power}
          value={act.on ? 'on' : 'off'}
          items={[
            { id: 'on', title: w.editor.on },
            { id: 'off', title: w.editor.off },
          ]}
          onPick={(k) => onChange({ ...act, on: k === 'on' })}
        />
      );
    case 'select_source':
      return (
        <KeyRow
          label={w.editor.source}
          placeholder={w.editor.pickSource}
          value={act.source}
          items={withOwn(
            (may?.sources ?? []).map((s) => ({ id: s.source, title: s.name })),
            act.source,
          )}
          onPick={(source) => onChange({ ...act, source })}
        />
      );
    case 'tune_radio':
      return (
        <KeyRow
          label={w.editor.preset}
          placeholder={w.editor.pickPreset}
          value={act.preset}
          items={withOwn(
            (may?.presets ?? []).map((p) => ({ id: p.preset, title: p.name })),
            act.preset,
          )}
          onPick={(preset) => onChange({ ...act, preset })}
        />
      );
    case 'remote_action':
      return (
        <KeyRow
          label={w.editor.key}
          placeholder={w.editor.pickKey}
          value={act.key}
          // The step's own key is one of the sixteen fixed keys: it keeps its word even when the player no longer lists it.
          items={[...new Set([...(act.key ? [act.key] : []), ...(may?.keys ?? [])])].map((k) => ({
            id: k,
            title: w.keys[k],
          }))}
          onPick={(key) => onChange({ ...act, key: key as MediaRemoteKey })}
        />
      );
    case 'screen_power':
      return (
        <>
          <Choice
            label={w.editor.move}
            value={act.move}
            items={[
              { id: 'deploy', title: w.control.deploy },
              { id: 'retract', title: w.control.retract },
              { id: 'stop', title: w.control.stopMove },
            ]}
            // A stop takes no position; a move starts all the way.
            onPick={(move) => onChange({ kind: 'screen_power', move })}
          />
          {act.move !== 'stop' ? (
            <>
              <TogglesRow
                label={w.editor.allTheWay}
                items={[{ id: 'all', title: w.editor.allTheWay }]}
                on={act.positionPct === undefined ? ['all'] : []}
                onToggle={() =>
                  onChange(
                    act.positionPct === undefined
                      ? { kind: 'screen_power', move: act.move, positionPct: null }
                      : { kind: 'screen_power', move: act.move },
                  )
                }
              />
              {act.positionPct !== undefined ? (
                <NumberRow
                  label={w.editor.position}
                  value={act.positionPct}
                  onChange={(positionPct) => onChange({ ...act, positionPct })}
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
          <KeyRow
            label={w.editor.group}
            placeholder={w.editor.pickGroup}
            value={act.group}
            items={withOwn(
              (choices.media?.groups ?? []).map((g) => ({ id: g.group, title: g.name })),
              act.group,
            )}
            onPick={(group) => onChange({ ...act, group })}
          />
          <NumberRow
            label={w.editor.percent}
            value={act.percent}
            onChange={(percent) => onChange({ ...act, percent })}
            unit="%"
          />
        </>
      );
    case 'group_join':
    case 'group_leave':
      return (
        <GroupRows act={act} onChange={onChange} choices={choices} w={w} sceneRoom={scene?.room ?? null} />
      );
  }
}

/** Playing together or leaving: who leads, and the players the step names, each a toggle of its own. */
function GroupRows({
  act,
  onChange,
  choices,
  w,
  sceneRoom = null,
}: {
  act: Extract<HomeMediaActForm, { kind: 'group_join' | 'group_leave' }>;
  onChange: (act: HomeMediaActForm) => void;
  choices: HomeEditorChoices;
  w: MW;
  /** A room's scene: only its players lead or join, and none of another room. */
  sceneRoom?: string | null;
}) {
  const players = (choices.media?.players ?? []).filter(
    (p) => p.kind !== 'projection_screen' && (sceneRoom === null || p.room === sceneRoom),
  );
  const leader = act.kind === 'group_join' ? act.leader : null;
  const leaderRoom = leader ? (choices.media?.player(leader)?.room ?? null) : null;
  const crossRoom = act.kind === 'group_join' && act.crossRoom;
  const offered =
    sceneRoom !== null && choices.media
      ? homeSceneJoinChoices(leader, choices.media, sceneRoom)
      : players.filter(
          (p) =>
            p.player !== leader &&
            (act.kind === 'group_leave' || crossRoom || leaderRoom === null || p.room === leaderRoom),
        );
  // A room's scene never joins other rooms; a step that already says so keeps its switch, to turn it off.
  const crossOffered = sceneRoom === null || crossRoom;
  // Every player the step names stays shown, also one Home doesn't list or another room's.
  const shown = [
    ...act.members.filter((m) => !offered.some((p) => p.player === m)).map((m) => ({ id: m, title: m })),
    ...offered.map((p) => ({ id: p.player, title: p.roomName ? `${p.name} · ${p.roomName}` : p.name })),
  ];
  return (
    <>
      {act.kind === 'group_join' ? (
        <KeyRow
          label={w.editor.leader}
          placeholder={w.editor.pickLeader}
          value={act.leader}
          items={withOwn(
            players.map((p) => ({ id: p.player, title: p.name })),
            act.leader,
          )}
          onPick={(key) => onChange({ ...act, leader: key, members: act.members.filter((m) => m !== key) })}
        />
      ) : null}
      <Hint text={w.editor.members} />
      <TogglesRow
        label={w.editor.members}
        items={shown}
        on={act.members}
        onToggle={(id) =>
          onChange({
            ...act,
            members: act.members.includes(id) ? act.members.filter((m) => m !== id) : [...act.members, id],
          })
        }
      />
      {act.kind === 'group_join' && crossOffered ? (
        <TogglesRow
          label={w.editor.crossRoom}
          items={[{ id: 'cross', title: w.editor.crossRoom }]}
          on={act.crossRoom ? ['cross'] : []}
          onToggle={() => onChange({ ...act, crossRoom: !act.crossRoom })}
        />
      ) : null}
    </>
  );
}
