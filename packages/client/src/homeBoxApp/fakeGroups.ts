/** Linden Lane's group reviews, held rules and local groups belong to one demo box. */
import {
  type ChannelRow,
  channelWrites,
  type DeviceChannelsInput,
  type DeviceChannelsOutput,
  deviceOfValue,
  GROUP_CONFIRM_SECONDS,
  GROUP_DETAIL_MEMBERS_MAX,
  GROUP_DETAIL_RULES_MAX,
  GROUP_NEXT_MAX,
  GROUP_PREVIEW_MEMBERS_MAX,
  GROUP_PREVIEW_RULES_MAX,
  type GroupChange,
  GroupMember,
  type GroupNextAction,
  type GroupPreview,
  type GroupPreviewMember,
  type GroupPreviewRule,
  type GroupReading,
  GroupRow,
  type GroupRule,
  type GroupsInput,
  type GroupsOutput,
  type GroupsSummary,
  groupConfirmCheck,
  groupNeedsReview,
  groupPreviewCheck,
  type HomeLiveMessage,
} from '@whombat/home-api/v2';
import {
  GROUP_EXAMPLES as examples,
  GROUP_ACTION_EXAMPLES,
  GROUP_MEMBERS,
  GROUP_REFS,
  GROUP_ROWS,
  GROUPS_SUMMARY,
} from '@whombat/home-api/v2/examples';

type Owner = { person: string; name: string };
type Group = {
  row: GroupRow;
  members: GroupMember[];
  rules: GroupRule[];
  op: GroupReading['op'] | null;
  // Only live channel selections have writer bindings. Imported members come from the group fixtures.
  writers: Map<string, string>;
};
type Review = {
  person: string;
  revision: number;
  confirm: string;
  expires: number;
  bound: string;
  change: GroupChange;
};
type Saved = Extract<GroupsOutput, { status: 'saved' }>;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const ref = () => Array.from(random(16), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');
const kept = { change: 'kept' } as const;

function light({ value, name, room }: Pick<GroupPreviewMember, 'value' | 'name' | 'room'>): GroupMember {
  return {
    value,
    device: deviceOfValue(value),
    name,
    room,
    target: null,
    kind: 'light',
    write: 'allowed',
    change: kept,
    problem: null,
    inverted: false,
    depth: 0,
  };
}

function seed() {
  const groups = new Map<string, Group>();
  function add(row: unknown, members: readonly unknown[], rules: readonly GroupRule[] = []) {
    const parsed = GroupRow.parse(row);
    groups.set(parsed.group, {
      row: parsed,
      members: members.map((m) => GroupMember.parse(m)),
      rules: [...rules],
      op: parsed.source === 'local' && parsed.reads ? 'any_on' : null,
      writers: new Map(),
    });
  }
  add(GROUP_ROWS.studyPower, GROUP_MEMBERS.studyPower, examples.group.output.rules);
  add(GROUP_ROWS.hallMotion, GROUP_MEMBERS.hallMotion, examples.motion.output.rules);
  add(GROUP_ROWS.outdoorTemp, GROUP_MEMBERS.outdoorTemp);
  add(GROUP_ROWS.kitchenArea, GROUP_MEMBERS.kitchenArea, [
    {
      rule: GROUP_REFS.kitchenMorning,
      name: 'Kitchen in the morning',
      uses: 'writes',
      scene: null,
      state: 'covered',
    },
    {
      rule: 'hr_kitchendinneraaa',
      name: 'Dinner time',
      uses: 'writes',
      scene: GROUP_REFS.kitchenDinner,
      state: 'covered',
    },
  ]);
  add(GROUP_ROWS.livingLights, GROUP_MEMBERS.livingLights, [
    {
      rule: GROUP_REFS.livingEvening,
      name: examples.editPreview.output.rules[0].name,
      uses: 'both',
      scene: null,
      state: 'covered',
    },
  ]);
  add(GROUP_ROWS.gardenLights, examples.removePreview.output.members.map(light));
  // An inverted alias has no derived helper. Keep both underlying contacts visible.
  add(
    {
      ...GROUP_ROWS.outdoorTemp,
      group: 'hg_gardencontactsaa',
      name: 'Garden entrances',
      source: 'group',
      mode: 'all',
      blocked: ['inverted'],
      members: { total: 2, added: 0, removed: 0, moved: 0, unmatched: 0 },
    },
    [
      {
        ...GROUP_MEMBERS.hallMotion[2],
        value: 'garden-gate.open',
        device: 'garden-gate',
        room: 'garden',
        name: 'Gate',
        inverted: true,
        depth: 1,
      },
      {
        ...GROUP_MEMBERS.hallMotion[2],
        value: 'hall-front-door.open',
        device: 'hall-front-door',
        room: 'hall',
        name: 'Front door',
      },
    ],
  );
  return groups;
}

function recount(g: Group, sort = true) {
  const { members, rules, row } = g;
  if (sort)
    members.sort(
      (a, b) =>
        Number(a.change.change === 'kept') - Number(b.change.change === 'kept') ||
        Number(b.write === 'pending') - Number(a.write === 'pending') ||
        a.name.localeCompare(b.name),
    );
  row.members = {
    total: members.length,
    added: members.filter((m) => m.change.change === 'added').length,
    removed: members.filter((m) => m.change.change === 'removed').length,
    moved: members.filter((m) => m.change.change === 'moved').length,
    unmatched: members.filter((m) => !m.value).length,
  };
  row.writes = {
    allowed: members.filter((m) => m.write === 'allowed').length,
    pending: members.filter((m) => m.write === 'pending').length,
  };
  row.rules = rules.length;
  row.held = rules.filter((r) => r.state === 'held').length;
}

function detail(g: Group, revision: number): GroupsOutput {
  const { row: group, members, rules } = g;
  const next: GroupNextAction[] = [];
  if (groupNeedsReview(group)) next.push('approve');
  if (members.some((m) => m.problem === 'tie')) next.push('choose_writer');
  if (group.held) next.push('check_rule', 'reapprove');
  if (group.members.unmatched) next.push('add_device');
  if (group.blocked.length) next.push('bring_in_again');
  const effects = (['power', 'brightness'] as const).flatMap((action) => {
    const affected = members.filter((m) => {
      if (action === 'brightness')
        return (
          m.value?.endsWith('.level') ||
          GROUP_ACTION_EXAMPLES.dim.output.writes.some((w) => w.member === m.value)
        );
      return !m.value?.endsWith('.level');
    });
    const reaches = affected.filter((m) => m.write === 'allowed').length;
    const pending = affected.filter((m) => m.write === 'pending').length;
    const writers = rules.filter((r) => r.uses !== 'reads');
    return reaches + pending
      ? [
          {
            action,
            reaches,
            pending,
            rules: writers.length,
            scenes: new Set(writers.flatMap((r) => (r.scene ? [r.scene] : []))).size,
          },
        ]
      : [];
  });
  const listed = members.slice(0, GROUP_DETAIL_MEMBERS_MAX);
  const uses = rules.slice(0, GROUP_DETAIL_RULES_MAX);
  return {
    status: 'group',
    revision,
    group,
    members: listed,
    membersMore: members.length - listed.length,
    effects,
    rules: uses,
    rulesMore: rules.length - uses.length,
    next: next.slice(0, GROUP_NEXT_MAX),
  };
}

function previewEffects(g: Group | undefined, change: GroupChange, added: ChannelRow[]) {
  const members: GroupPreviewMember[] = added.map((m) => ({
    value: m.value,
    name: m.name,
    room: m.room,
    change: 'added',
    before: 'none',
    after: 'allowed',
  }));
  for (const m of g?.members ?? []) {
    if (!m.value) continue;
    const remove = change.kind === 'edit' && change.remove.includes(m.value);
    const approve = change.kind === 'approve' && m.write === 'pending';
    members.push({
      value: m.value,
      name: m.name,
      room: m.room,
      change: remove ? 'removed' : m.change.change,
      before: m.write,
      after: remove || change.kind === 'remove' ? 'none' : approve ? 'allowed' : m.write,
    });
  }
  members.sort(
    (a, b) =>
      Number(a.before === a.after && a.change === 'kept') -
      Number(b.before === b.after && b.change === 'kept'),
  );
  const gained = members.filter((m) => m.after === 'allowed' && m.before !== 'allowed').length;
  const lost = members.filter((m) => m.before === 'allowed' && m.after !== 'allowed').length;
  const before = g?.row.reads ?? null;
  const reading = change.kind === 'remove' ? null : change.kind === 'approve' ? undefined : change.reads;
  const after = reading === undefined ? before : reading ? `helper.${reading.helper}` : null;
  const updated =
    g?.row.helper === 'kept_live' ||
    (change.kind === 'edit' &&
      (change.add.length + change.remove.length > 0 ||
        (reading && (before !== after || reading.op !== g?.op))));
  const reads: GroupPreview['reads'] = {
    before,
    after,
    helper:
      after === null
        ? before
          ? 'removed'
          : 'unchanged'
        : !before
          ? 'installed'
          : updated
            ? 'updated'
            : 'unchanged',
  };
  const rules: GroupPreviewRule[] = [];
  for (const { rule, name, uses, state } of g?.rules ?? []) {
    if (change.kind === 'remove' || state === 'off') continue;
    if (uses !== 'reads' && gained) rules.push({ rule, name, effect: 'held', members: gained });
    else if (uses !== 'reads' && lost) rules.push({ rule, name, effect: 'narrowed', members: lost });
    else if (uses !== 'writes' && reads.helper === 'updated')
      rules.push({
        rule,
        name,
        effect: 'reads_changed',
        members: Math.max(1, members.filter((m) => m.change !== 'kept').length),
      });
  }
  const listed = members.slice(0, GROUP_PREVIEW_MEMBERS_MAX);
  const affected = rules.slice(0, GROUP_PREVIEW_RULES_MAX);
  return {
    group: g?.row.group ?? null,
    version: g?.row.version ?? null,
    members: listed,
    membersMore: members.length - listed.length,
    writes: { gained, lost },
    reads,
    rules: affected,
    rulesMore: rules.length - affected.length,
  };
}

function writerOf(channel: ChannelRow) {
  return JSON.stringify([channel.identity, channel.writer, channel.terms]);
}
function writable(channel: ChannelRow) {
  return channel.identity.match === 'exact' && channelWrites(channel.writer);
}
function requireWriter(channel: ChannelRow | null) {
  if (!channel || !writable(channel)) throw new Error('Missing reviewed writer');
  return channel;
}
function channelMember(channel: ChannelRow): GroupMember {
  return {
    ...light(channel),
    kind: channel.terms.valueType === 'number' ? 'light' : 'unknown',
    problem: channel.fresh.availability === 'available' ? null : 'unavailable',
  };
}

export function createDemoGroups(
  now: () => string,
  emit: (message: HomeLiveMessage) => void,
  channels: (input: DeviceChannelsInput, owner: Owner) => DeviceChannelsOutput,
  seeded = true,
) {
  const groups = seeded ? seed() : new Map<string, Group>();
  // The examples give the initial target order, including each member’s request index.
  for (const g of groups.values()) recount(g, false);
  let revision: number = GROUPS_SUMMARY.revision;
  const cursors = new Map<string, { query: string; offset: number }>();
  const pending = new Map<string, Review>();
  const saved = new Map<string, { confirm: string; result: Saved }>();

  function summary(): GroupsSummary {
    const out: GroupsSummary = {
      revision,
      checked: now(),
      record: 'ok',
      groups: { group: 0, aggregate: 0, area: 0, local: 0 },
      review: { new: 0, changed: 0, gone: 0 },
      pending: 0,
      unmatched: 0,
      held: 0,
    };
    for (const { row } of groups.values()) {
      out.groups[row.source]++;
      if (row.review !== 'reviewed' && row.review !== 'unreadable') out.review[row.review]++;
      out.pending += row.writes.pending;
      out.unmatched += row.members.unmatched;
      out.held += row.held;
    }
    return out;
  }

  function changed() {
    revision++;
    cursors.clear();
    emit({ kind: 'changed', what: ['rules', 'devices'] });
  }

  // Re-read selections through the same inventory the picker uses. Losing the writer narrows the
  // group immediately. Even a returning writer needs review before it can gain permission again.
  function refresh(channel: (value: string) => ChannelRow | null) {
    let updated = false;
    for (const g of groups.values()) {
      let dirty = false;
      for (const m of g.members) {
        if (!m.value || !g.writers.has(m.value)) continue;
        const c = channel(m.value);
        m.problem =
          c?.fresh.availability !== 'available'
            ? 'unavailable'
            : c.writer.state === 'tie'
              ? 'tie'
              : c.identity.match !== 'exact'
                ? 'inferred'
                : null;
        const write =
          !c || !writable(c)
            ? 'reads'
            : m.write === 'allowed' && g.writers.get(m.value) === writerOf(c)
              ? 'allowed'
              : 'pending';
        if (c && c.room !== m.room) {
          const from = m.change.change === 'moved' ? m.change.from : m.room;
          m.room = c.room;
          m.change = from === c.room ? kept : { change: 'moved', from };
          dirty = true;
        }
        if (c) m.name = c.name;
        if (m.write !== write) {
          m.write = write;
          dirty = true;
        }
      }
      if (!dirty) continue;
      g.row.review = 'changed';
      g.row.version++;
      recount(g);
      updated = true;
    }
    if (updated) changed();
  }

  function apply(
    change: GroupChange,
    owner: Owner,
    channel: (value: string) => ChannelRow | null,
  ): GroupRow | null {
    if (change.kind === 'remove') {
      groups.delete(change.group);
      return null;
    }
    const reviewed = { by: owner.name, at: now() };
    const g: Group | undefined =
      change.kind === 'create'
        ? {
            row: {
              ...GROUP_ROWS.gardenLights,
              group: `hg_${ref()}`,
              name: change.name,
              room: change.room,
              version: 0,
              blocked: [],
              reviewed,
            },
            members: [],
            rules: [],
            op: null,
            writers: new Map(),
          }
        : groups.get(change.group);
    if (!g) throw new Error('Missing reviewed group');
    const { row } = g;
    const widened =
      change.kind === 'approve' ? row.writes.pending > 0 : change.kind === 'edit' && change.add.length > 0;
    if (widened)
      g.rules = g.rules.map((r) =>
        r.state === 'covered' && r.uses !== 'reads' ? { ...r, state: 'held' } : r,
      );
    if (change.kind === 'approve') {
      g.members = g.members.filter((m) => m.change.change !== 'removed');
      for (const m of g.members) {
        m.change = kept;
        if (m.write !== 'pending') continue;
        m.write = 'allowed';
        if (m.value && g.writers.has(m.value))
          g.writers.set(m.value, writerOf(requireWriter(channel(m.value))));
      }
      row.review = 'reviewed';
      if (row.helper === 'kept_live') row.helper = 'installed';
    } else {
      if (change.name !== undefined) row.name = change.name;
      if (change.room !== undefined) row.room = change.room;
      if (change.reads !== undefined) {
        row.reads = change.reads ? `helper.${change.reads.helper}` : null;
        row.helper = row.reads ? 'installed' : 'none';
        g.op = change.reads?.op ?? null;
      }
      if (change.kind === 'edit') {
        g.members = g.members.filter((m) => !m.value || !change.remove.includes(m.value));
        for (const v of change.remove) g.writers.delete(v);
      }
      for (const value of change.kind === 'create' ? change.members : change.add) {
        const c = requireWriter(channel(value));
        g.members.push(channelMember(c));
        g.writers.set(value, writerOf(c));
      }
      if (g.members.every((m) => m.write === 'allowed' && m.change.change === 'kept'))
        row.review = 'reviewed';
    }
    row.version++;
    row.reviewed = reviewed;
    recount(g);
    groups.set(row.group, g);
    return row;
  }

  function current(owner: Owner) {
    const cache = new Map<string, ChannelRow | null>();
    let channelRevision: number | undefined;
    function channel(value: string) {
      if (!cache.has(value)) {
        const result = channels({ action: 'channel', value }, owner);
        if (result.status === 'channel') channelRevision = result.revision;
        cache.set(value, result.status === 'channel' ? result.channel : null);
      }
      return cache.get(value) ?? null;
    }
    refresh(channel);
    return {
      revision,
      channel,
      find: (id: string) => groups.get(id),
      get channelRevision() {
        return channelRevision;
      },
    };
  }

  function answer(input: GroupsInput, owner: Owner): GroupsOutput {
    const state = current(owner);
    const { channel } = state;
    const all = [...groups.values()].map((g) => g.row);
    const stale = { status: 'refused', why: 'stale', revision } as const;
    const unknown = { status: 'refused', why: 'unknown_ref', revision } as const;
    const additions = (change: GroupChange) =>
      change.kind === 'create' ? change.members : change.kind === 'edit' ? change.add : [];
    function bound(change: GroupChange) {
      const g = change.kind === 'create' ? null : groups.get(change.group);
      const values = [...additions(change), ...(g?.writers.keys() ?? [])];
      return JSON.stringify([
        change,
        g?.row,
        g?.members.map(({ problem, ...member }) => member),
        g?.op,
        g?.rules,
        values.map((v) => {
          const c = channel(v);
          return c ? [c.value, c.device, c.name, c.room, writerOf(c)] : null;
        }),
        values.length ? state.channelRevision : null,
      ]);
    }
    switch (input.action) {
      case 'summary':
        return { status: 'summary', summary: summary() };
      case 'group': {
        const g = groups.get(input.group);
        return g ? detail(g, revision) : unknown;
      }
      case 'members':
      case 'groups': {
        const { after, limit, ...filters } = input;
        const query = JSON.stringify([owner.person, revision, filters]);
        const cursor = after ? cursors.get(after) : undefined;
        if (after && cursor?.query !== query) return stale;
        const offset = cursor?.offset ?? 0;
        const end = offset + limit;
        function next(length: number) {
          if (end >= length) return null;
          for (const [id, p] of cursors) if (p.query === query && p.offset === end) return id;
          const id = ref();
          cursors.set(id, { query, offset: end });
          return id;
        }
        if (input.action === 'members') {
          const g = groups.get(input.group);
          if (!g) return unknown;
          const members = g.members.filter((m) => !input.change || m.change.change === input.change);
          return {
            status: 'members',
            revision,
            group: g.row.group,
            version: g.row.version,
            members: members.slice(offset, end),
            next: next(members.length),
          };
        }
        const rows = all
          .filter(
            (r) =>
              (!input.source || r.source === input.source) &&
              (!input.room || r.room === input.room) &&
              (!input.attention || groupNeedsReview(r)),
          )
          .sort(
            (a, b) =>
              Number(groupNeedsReview(b)) - Number(groupNeedsReview(a)) ||
              a.source.localeCompare(b.source) ||
              a.name.localeCompare(b.name),
          );
        return { status: 'groups', revision, rows: rows.slice(offset, end), next: next(rows.length) };
      }
      case 'preview': {
        const { change } = input;
        const g = change.kind === 'create' ? undefined : groups.get(change.group);
        const rules = g?.rules.filter((r) => r.state !== 'off') ?? [];
        const check = groupPreviewCheck(input, {
          revision,
          record: 'ok',
          group: g?.row ?? null,
          members: g?.members.flatMap((m) => (m.value ? [m.value] : [])) ?? [],
          value(value) {
            const c = channel(value);
            if (c) return writable(c) ? 'writes' : 'reads';
            // Existing fixture members can be duplicates, never new picker choices.
            if (g?.members.some((m) => m.value === value && m.write === 'allowed')) return 'writes';
            if (
              all.some((r) => r.reads === value) ||
              [...groups.values()].some((entry) => entry.members.some((m) => m.value === value))
            )
              return 'reads';
            return 'unknown';
          },
          nameTaken: (name, except) =>
            all.some(
              (r) =>
                r.source === 'local' && r.group !== except && r.name.toLowerCase() === name.toLowerCase(),
            ),
          wordTaken: (word) => all.some((r) => r.reads === `helper.${word}`),
          local: all.filter((r) => r.source === 'local').length,
          inUse: {
            reads: rules.some((r) => r.uses !== 'writes'),
            writes: rules.some((r) => r.uses !== 'reads'),
          },
        });
        if (check.do === 'refuse') return { status: 'refused', why: check.why, revision };
        const added = additions(change).map((v) => requireWriter(channel(v)));
        const effects = previewEffects(g, change, added);
        if (
          effects.reads.after &&
          effects.members.some((m) => m.after !== 'none' && m.value.endsWith('.level'))
        )
          return { status: 'refused', why: 'no_reading', revision };
        const confirm = Array.from(random(32), (b) => b.toString(16).padStart(2, '0')).join('');
        const time = Date.parse(now());
        for (const [token, p] of pending) if (p.expires <= time) pending.delete(token);
        const expires = time + GROUP_CONFIRM_SECONDS * 1000;
        pending.set(confirm, {
          confirm,
          person: owner.person,
          revision,
          change,
          expires,
          bound: bound(change),
        });
        return {
          status: 'preview',
          revision,
          change,
          ...effects,
          confirm,
          expires: new Date(expires).toISOString(),
        };
      }
      case 'confirm': {
        const { request, confirm } = input;
        const key = `${owner.person}:${request}`;
        const earlier = saved.get(key);
        const review = pending.get(confirm);
        const check = groupConfirmCheck(input, {
          now: Date.parse(now()),
          revision,
          person: owner.person,
          pending: review ?? null,
          earlier: earlier?.confirm ?? null,
          bound: review ? bound(review.change) : '',
        });
        if (check.do === 'refuse') return { status: 'refused', why: check.why, revision };
        if (check.do === 'again') {
          if (!earlier) throw new Error('Missing saved group review');
          const { result } = earlier;
          const group = result.group ? (groups.get(result.group.group)?.row ?? result.group) : null;
          return { ...result, again: true, group, summary: summary() };
        }
        if (!review) throw new Error('Missing group preview');
        const group = apply(review.change, owner, channel);
        pending.delete(confirm);
        changed();
        const result: Saved = {
          status: 'saved',
          again: false,
          request,
          change: review.change.kind,
          group,
          summary: summary(),
        };
        saved.set(key, { confirm, result });
        return result;
      }
    }
  }
  return { answer, current };
}
