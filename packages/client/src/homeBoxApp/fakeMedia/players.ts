/** All observations and actions stay in this one demo household. No driver, timers or retry queue. */
import {
  type HomeRole,
  MEDIA_FAN_OUT_MAX,
  type MediaAct,
  type MediaActInput,
  type MediaActOutput,
  type MediaGroupRow,
  type MediaInput,
  MediaOutput,
  type MediaPlayerRow,
  type MediaRefusal,
  type MediaReviewStep,
} from '@whombat/home-api/v2';
import { MEDIA_KEYS as keys, MEDIA_PAGE } from '@whombat/home-api/v2/examples';

function catalogue(now: string, cinemaRoom: string) {
  const [speaker, screen, study] = MEDIA_PAGE.players;
  const display = {
    ...speaker,
    player: keys.denTv,
    device: keys.denTv,
    name: 'Den TV',
    kind: 'tv',
    via: 'avr_ip',
    power: 'off',
    playback: 'idle',
    group: null,
    radio: null,
    last: null,
    observed: now,
    may: {
      permission: 'allowed',
      acts: ['display_power', 'set_volume', 'set_mute', 'select_source', 'remote_action'],
      maxVolume: 60,
      sources: [{ source: 'hdmi-1', kind: 'hdmi', name: 'HDMI 1' }],
      presets: [],
      keys: ['play', 'pause', 'stop', 'menu', 'next'],
    },
  };
  return MediaOutput.parse({
    ...MEDIA_PAGE,
    players: [
      { ...speaker, observed: now, last: null },
      { ...screen, room: cinemaRoom, observed: now, fresh: true },
      { ...study, observed: now },
      {
        ...speaker,
        player: keys.kitchenSpeaker,
        device: keys.kitchenSpeaker,
        name: 'Kitchen speaker',
        room: 'kitchen',
        availability: 'offline',
        fresh: false,
        observed: null,
        last: null,
        playback: 'unknown',
        volume: null,
        muted: null,
        power: 'unknown',
        radio: null,
      },
      display,
      {
        ...display,
        player: keys.atticProjector,
        device: keys.atticProjector,
        name: 'Attic projector',
        room: cinemaRoom,
        kind: 'projector',
        via: 'pjlink',
        lampHours: 412,
        may: { ...display.may, acts: ['display_power', 'set_mute', 'select_source'], keys: [] },
      },
      {
        ...study,
        player: 'loft-speaker',
        device: 'loft-speaker',
        name: 'Loft speaker',
        room: 'attic',
        private: false,
        observed: now,
      },
    ],
  });
}

type Target = Pick<MediaActInput, 'player' | 'act' | 'room'>;
export function createPlayers(now: () => string, seedMediaScenes = false) {
  // The contract examples have an attic room. In the scene rehearsal it is a floor containing the study.
  const page = catalogue(now(), seedMediaScenes ? 'study' : 'attic');
  const players = new Map(page.players.map((p) => [p.player, p]));
  const groups = new Map(page.groups?.map((g) => [g.group, g]));
  const requests = new Map<string, MediaActOutput>();
  let nextGroup = 0;
  const get = (player: string) => players.get(player);
  function list(input: MediaInput): MediaOutput {
    if (input.after) return { players: [], groups: null, next: null };
    return { players: page.players, groups: [...groups.values()], next: null };
  }
  function inspect({ player, act, room }: Target, role: HomeRole, confirmed: boolean) {
    const p = get(player);
    const group = p?.group ? groups.get(p.group) : undefined;
    const ids = new Set([player]);
    if (act.kind === 'group_join' || act.kind === 'group_leave') for (const id of act.members) ids.add(id);
    if (act.kind === 'group_volume' || act.kind === 'group_leave')
      for (const id of group?.members ?? []) ids.add(id);
    const targets = [...ids].flatMap((id) => get(id) ?? []);
    const crossRoom = targets.some((t) => t.room !== p?.room);
    function check(): MediaRefusal | null {
      if (!p || targets.length !== ids.size) return 'unknown_player';
      if (ids.size > MEDIA_FAN_OUT_MAX) return 'limit';
      if (room && room !== p.room) return 'wrong_room';
      if (crossRoom && (act.kind === 'group_join' ? !act.crossRoom : room)) return 'wrong_room';
      if (crossRoom && role === 'member') return 'not_allowed';
      for (const t of targets) {
        if (!t.may) return 'permission_off';
        if (!t.may.acts.includes(act.kind)) return 'not_supported';
        if (t.may.permission === 'ask' && !confirmed) return 'needs_confirm';
        if (t.availability !== 'online') return 'offline';
        if ('percent' in act && act.percent > t.may.maxVolume) return 'out_of_range';
      }
      switch (act.kind) {
        case 'group_join':
          if (player !== act.leader || targets.some((t) => t.group)) return 'invalid';
          break;
        case 'group_leave':
          if (!group || act.members.some((id) => id === group.leader || !group.members.includes(id)))
            return 'invalid';
          break;
        case 'group_volume':
          if (group?.group !== act.group) return 'invalid';
          break;
        case 'step_volume': {
          if (p.volume === null) return 'busy';
          const next = p.volume + (act.direction === 'up' ? 1 : -1) * act.stepPct;
          if (next < 0 || next > (p.may?.maxVolume ?? 0)) return 'out_of_range';
          break;
        }
        case 'select_source':
          if (!p.may?.sources.some((s) => s.source === act.source)) return 'unknown_source';
          break;
        case 'tune_radio':
          if (!p.may?.presets.some((s) => s.preset === act.preset)) return 'unknown_preset';
          break;
        case 'remote_action':
          if (!p.may?.keys.includes(act.key)) return 'not_supported';
          break;
      }
      return null;
    }
    const problem = check();
    return { targets, crossRoom, problem };
  }
  function review(target: Target, role: HomeRole, index: number, path: string): MediaReviewStep {
    const { targets, crossRoom, problem } = inspect(target, role, false);
    return {
      index,
      path,
      player: target.player,
      act: target.act,
      room: get(target.player)?.room ?? null,
      problem,
      crossRoom,
      reaches: problem ? [] : targets.map((p) => p.player),
    };
  }
  function apply(p: MediaPlayerRow, act: MediaAct, targets: MediaPlayerRow[]): 'sent' | 'confirmed' {
    switch (act.kind) {
      case 'set_volume':
        p.volume = act.percent;
        break;
      case 'step_volume':
        p.volume = (p.volume ?? 0) + (act.direction === 'up' ? 1 : -1) * act.stepPct;
        break;
      case 'set_mute':
        p.muted = act.muted;
        break;
      case 'select_source':
        p.source = act.source;
        break;
      case 'tune_radio':
        p.radio = act.preset;
        p.playback = 'playing';
        break;
      case 'display_power':
        p.power = act.on ? 'on' : 'off';
        if (!act.on) {
          p.playback = 'idle';
          p.source = null;
        }
        break;
      case 'remote_action':
        if (act.key === 'menu') return 'sent';
        p.playback = act.key === 'play' ? 'playing' : act.key === 'pause' ? 'paused' : 'stopped';
        break;
      case 'screen_power':
        p.screen = {
          state: act.move === 'stop' ? 'stopped' : act.move === 'deploy' ? 'moving_down' : 'moving_up',
          position: null,
        };
        return 'sent';
      case 'group_join': {
        const group: MediaGroupRow = {
          group: `group-${++nextGroup}`,
          name: `${p.name} group`,
          leader: p.player,
          members: targets.map((t) => t.player),
          rooms: [...new Set(targets.map((t) => t.room))],
          volume: p.volume,
          muted: p.muted,
          playback: p.playback,
          availability: 'online',
          disconnected: [],
          private: targets.some((t) => t.private),
        };
        groups.set(group.group, group);
        for (const t of targets) t.group = group.group;
        break;
      }
      case 'group_leave': {
        const group = groups.get(p.group ?? '');
        if (!group) throw Error('missing reviewed group');
        const left = targets.filter((t) => !act.members.includes(t.player));
        for (const t of targets) if (left.length === 1 || !left.includes(t)) t.group = null;
        if (left.length === 1) groups.delete(group.group);
        else {
          group.members = left.map((t) => t.player);
          group.rooms = [...new Set(left.map((t) => t.room))];
          group.private = left.some((t) => t.private);
        }
        break;
      }
      case 'group_volume': {
        const group = groups.get(act.group);
        if (!group) throw Error('missing reviewed group');
        group.volume = act.percent;
        for (const t of targets) t.volume = act.percent;
        break;
      }
    }
    return 'confirmed';
  }
  function act(
    input: MediaActInput,
    person: string,
    role: HomeRole,
    pause: 'paused' | 'restoring' | null,
    by: 'person' | 'scene' = 'person',
  ): MediaActOutput {
    const { player, request, act } = input;
    const key = JSON.stringify([person, request]);
    const old = requests.get(key);
    if (old) return { ...old, again: true };
    const p = get(player);
    const { problem, targets } = inspect(input, role, input.confirmed);
    const why = pause ?? problem;
    const base = { player, request, again: false };
    let answer: MediaActOutput;
    if (why || !p) answer = { ...base, status: 'refused', why: why ?? 'unknown_player' };
    else if ((p.kind === 'tv' || p.kind === 'projector') && p.power !== 'on' && act.kind !== 'display_power')
      answer = { ...base, status: 'refused', why: 'busy' };
    // The TV loses the reply to Next. Its previous observation cannot confirm a track change.
    else if (act.kind === 'remote_action' && act.key === 'next') {
      p.fresh = false;
      answer = { ...base, status: 'failed', why: 'timeout', uncertain: true };
    } else {
      const status = apply(p, act, targets);
      answer = { ...base, status };
      if (status === 'confirmed')
        for (const t of targets) {
          t.observed = now();
          t.fresh = true;
        }
    }
    if (p)
      p.last = {
        at: now(),
        by,
        act: act.kind,
        outcome: answer.status,
        uncertain: answer.status === 'failed' && answer.uncertain,
        why: 'why' in answer ? answer.why : null,
      };
    requests.set(key, answer);
    return answer;
  }
  return { list, get, act, review, inspect };
}
