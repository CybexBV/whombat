/** Linden Lane's channel review and local push inventory, private to one demo box. */
import {
  ChannelApproval,
  ChannelRow,
  type ChannelSummary,
  channelWrites,
  type DeviceChannelsInput,
  type DeviceChannelsOutput,
  type HomeLiveMessage,
  PushCandidate,
  type PushChange,
  PushConnection,
  PushEndpointRow,
  PushKey,
  PushNode,
  type PushPreviewEndpoint,
  type PushSetupInput,
  type PushSetupOutput,
  type PushSummary,
  pushCapacityAfter,
  pushPreviewCheck,
  SETUP_CONFIRM_SECONDS,
  setupConfirmCheck,
  type WriterPreviewInput,
  type WriterPreviewRule,
  WriterTie,
  writerPreviewCheck,
} from '@whombat/home-api/v2';
import {
  CHANNEL_EXAMPLES,
  CHANNEL_REFS,
  CHANNEL_ROWS,
  CHANNEL_SUMMARY,
  CHANNEL_TIES,
  PUSH_EXAMPLES,
  PUSH_REFS,
  PUSH_SUMMARY,
} from '@whombat/home-api/v2/examples';

type Owner = { person: string; name: string };
type Page = Extract<DeviceChannelsInput | PushSetupInput, { limit: number }>;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const ref = () => Array.from(random(16), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');

function reviews<T>() {
  type Review = { person: string; revision: number; confirm: string; expires: number; change: T };
  let pending: Review | null = null;
  const saved = new Map<string, Review>();
  return {
    preview(person: string, revision: number, now: number, change: T, fits = true) {
      pending = null;
      if (!fits) return { confirm: null, expires: null };
      const confirm = Array.from(random(32), (b) => b.toString(16).padStart(2, '0')).join('');
      const expires = now + SETUP_CONFIRM_SECONDS * 1000;
      pending = { person, revision, confirm, expires, change };
      return { confirm, expires: new Date(expires).toISOString() };
    },
    confirm(person: string, revision: number, now: number, input: { request: string; confirm: string }) {
      const key = `${person}:${input.request}`;
      const earlier = saved.get(key);
      const check = setupConfirmCheck(input, {
        person,
        revision,
        now,
        pending,
        earlier: earlier?.confirm ?? null,
      });
      if (check.do === 'refuse') return { status: 'refused', why: check.why, revision } as const;
      const review = check.do === 'again' ? earlier : pending;
      if (!review) throw new Error('Missing reviewed change');
      if (check.do === 'apply') {
        saved.set(key, review);
        pending = null;
      }
      return {
        status: 'saved',
        again: check.do === 'again',
        request: input.request,
        change: review.change,
      } as const;
    },
  };
}

function pages() {
  const cursors = new Map<string, { query: string; start: number }>();
  return {
    clear: () => cursors.clear(),
    read<T, K extends string>(input: Page, revision: number, field: K, rows: T[]) {
      const { after, limit, ...filters } = input;
      const query = JSON.stringify([revision, filters]);
      const cursor = after && cursors.get(after);
      if (after && (!cursor || cursor.query !== query))
        return { status: 'refused', why: 'stale', revision } as const;
      const start = cursor ? cursor.start : 0;
      const end = start + limit;
      let next = null;
      if (end < rows.length) {
        for (const [id, page] of cursors) if (page.query === query && page.start === end) next = id;
        if (!next) {
          next = ref();
          cursors.set(next, { query, start: end });
        }
      }
      return { revision, next, [field]: rows.slice(start, end) } as {
        revision: number;
        next: string | null;
      } & Record<K, T[]>;
    },
  };
}

const unknown = { availability: 'unknown', at: null } as const;
const unavailable = { availability: 'unavailable', at: null } as const;
const writes = { state: 'writes' } as const;
const reads = { state: 'read_only', why: 'reads_only' } as const;
const attention = (row: ChannelRow) =>
  row.writer.state === 'tie' ||
  row.identity.match !== 'exact' ||
  row.held > 0 ||
  row.fresh.availability !== 'available';

function fixedChannels(at: string): ChannelRow[] {
  const {
    landingTie,
    landingCopy,
    hallChosen,
    hallNotChosen,
    studyGuess,
    porchSecondary,
    kitchenWrites,
    gardenReads,
  } = CHANNEL_ROWS;
  const level = kitchenWrites.terms;
  const own = { ...hallChosen.identity, output: null, gang: null };
  const porch = {
    ...porchSecondary,
    device: 'porch-light',
    name: 'Porch light',
    protocol: 'zigbee',
    writer: writes,
    identity: { ...porchSecondary.identity, interview: 'done' },
  };
  const rows = [
    landingTie,
    { ...landingTie, value: 'landing-lamp.level', terms: level },
    landingCopy,
    { ...landingCopy, value: 'landing-lamp-2.level', terms: level },
    hallChosen,
    hallNotChosen,
    {
      ...hallChosen,
      value: 'hall-switch.on-l1',
      identity: { ...hallChosen.identity, output: CHANNEL_REFS.hallGangOne, gang: { number: 1, of: 2 } },
      writer: writes,
      rules: 0,
    },
    porchSecondary,
    { ...porchSecondary, value: 'porch-light-hue.level', terms: level },
    { ...porch, value: 'porch-light.on' },
    { ...porch, value: 'porch-light.level', terms: level },
    studyGuess,
    // The kitchen lights also appear in the routine editor. Power is a switch, brightness is a separate value.
    ...[
      ['kitchen-ceiling', 'Ceiling', true],
      ['kitchen-island', 'Kitchen island', false],
      ['kitchen-cupboards', 'Under the cupboards', true],
    ].flatMap(([device, name, dimmable]) => {
      const lamp = {
        ...hallChosen,
        device,
        name,
        room: 'kitchen',
        protocol: 'knx',
        identity: { ...own, output: `po_${ref()}` },
        writer: writes,
      };
      return [
        { ...lamp, value: `${device}.on` },
        ...(dimmable
          ? [
              {
                ...lamp,
                value: `${device}.level`,
                terms: level,
                identity: { ...own, output: `po_${ref()}` },
              },
            ]
          : []),
      ];
    }),
    // Same name on different bridges. Each has its own output, independent of its label.
    ...['east', 'west', 'north', 'south'].flatMap((wing) => {
      const device = `${wing}-lamp`;
      const lamp = {
        ...porchSecondary,
        device,
        name: 'Wall lamp',
        room: wing,
        writer: writes,
        identity: { ...own, output: `po_${ref()}` },
      };
      return [
        { ...lamp, value: `${device}.on` },
        { ...lamp, value: `${device}.level`, terms: level },
      ];
    }),
    {
      ...gardenReads,
      device: 'cellar-sensor',
      name: 'Cellar sensor',
      value: 'cellar-sensor.temperature',
      protocol: 'modbus',
      fresh: unavailable,
    },
  ];
  return rows.map((row) =>
    ChannelRow.parse({ ...row, fresh: row.fresh.at ? { availability: 'available', at } : row.fresh }),
  );
}

function pushChannel(endpoint: PushEndpointRow, value: string): ChannelRow {
  const { gardenReads, kitchenWrites, landingTie } = CHANNEL_ROWS;
  const fixture = value === kitchenWrites.value ? kitchenWrites : gardenReads;
  const terms = value.endsWith('.level')
    ? kitchenWrites.terms
    : endpoint.type === 'sensor'
      ? gardenReads.terms
      : landingTie.terms;
  return ChannelRow.parse({
    ...fixture,
    device: endpoint.device,
    value,
    name: value === gardenReads.value ? gardenReads.name : endpoint.name,
    protocol: endpoint.family,
    room: endpoint.node === PUSH_REFS.kitchenNode ? 'kitchen' : null,
    identity: {
      ...fixture.identity,
      output: endpoint.write
        ? endpoint.device === kitchenWrites.device
          ? CHANNEL_REFS.kitchenOutput
          : `po_${ref()}`
        : null,
    },
    terms: { ...terms, direction: endpoint.write ? 'read_write' : 'read' },
    fresh: endpoint.fresh,
    writer: endpoint.write ? writes : reads,
  });
}

export function createDemoChannelSetup(
  now: () => string,
  emit: (message: HomeLiveMessage) => void,
  many = false,
) {
  const at = now();
  let channelRevision: number = CHANNEL_SUMMARY.revision;
  let pushRevision: number = PUSH_SUMMARY.revision;
  const writers = reviews<WriterPreviewInput>();
  const pushes = reviews<PushChange>();
  const channelPages = pages();
  const pushPages = pages();
  const ties = Object.values(CHANNEL_TIES).map((t) => WriterTie.parse(t));
  const approvals = CHANNEL_EXAMPLES.approvals.output.approvals.map((a) => ChannelApproval.parse(a));
  const hallRule = CHANNEL_EXAMPLES.revokePreview.output.rules[0];
  const hallValue = CHANNEL_ROWS.hallChosen.value;
  const connections = PUSH_SUMMARY.connections.map((c) => PushConnection.parse({ ...c, since: at }));
  const nodes = PUSH_EXAMPLES.nodes.output.nodes.map((n) => PushNode.parse({ ...n, since: n.since && at }));
  const keys = PUSH_EXAMPLES.keys.output.keys.map((k) => PushKey.parse({ ...k, added: at }));
  const fresh = { availability: 'available', at } as const;
  const candidates = PUSH_EXAMPLES.candidates.output.candidates.map((c) =>
    PushCandidate.parse({ ...c, seen: at, fresh }),
  );
  let endpoints = PUSH_EXAMPLES.endpoints.output.endpoints.map((e) =>
    PushEndpointRow.parse({ ...e, added: at, fresh: e.status === 'live' ? fresh : unknown }),
  );
  const temp = PUSH_EXAMPLES.endpoints.output.endpoints[2];
  candidates.push(
    PushCandidate.parse({
      ...PUSH_EXAMPLES.candidates.output.candidates[1],
      candidate: 'pd_kitchentempaaaaa',
      type: temp.type,
      unit: temp.unit,
      name: temp.name,
      endpoint: temp.endpoint,
      status: 'added',
      seen: at,
      fresh: unknown,
    }),
  );
  if (many) {
    candidates.push(
      PushCandidate.parse({
        ...PUSH_EXAMPLES.candidates.output.candidates[1],
        candidate: `pd_${ref()}`,
        name: 'Vent switch',
        type: 'switch',
        canWrite: true,
        status: 'unsupported',
        unsupported: ['assumed_state'],
        seen: at,
        fresh,
      }),
      PushCandidate.parse({
        ...PUSH_EXAMPLES.candidates.output.candidates[0],
        candidate: `pd_${ref()}`,
        name: 'Attic plug',
        status: 'stale',
        seen: at,
        fresh: { availability: 'stale', at },
      }),
    );
    // Enough discoveries to fill each independent budget and still have a candidate left.
    for (const sample of PUSH_EXAMPLES.candidates.output.candidates.slice(0, 2)) {
      for (let i = 1; i <= 48; i++)
        candidates.push(
          PushCandidate.parse({
            ...sample,
            candidate: `pd_${ref()}`,
            name: `${sample.name} ${i}`,
            seen: at,
            fresh,
          }),
        );
    }
  }
  for (const n of nodes) n.candidates = candidates.filter((c) => c.node === n.node).length;
  let rows = [
    ...fixedChannels(at),
    ...endpoints.flatMap((e) => e.values.map((value) => pushChannel(e, value))),
  ];

  function changed(push: boolean) {
    channelRevision++;
    channelPages.clear();
    if (push) {
      pushRevision++;
      pushPages.clear();
    }
    emit({ kind: 'changed', what: push ? ['devices', 'discovery', 'connectors'] : ['devices', 'rules'] });
  }

  function channelSummary(): ChannelSummary {
    return {
      revision: channelRevision,
      checked: now(),
      values: rows.length,
      writes: rows.filter((r) => channelWrites(r.writer)).length,
      readOnly: rows.filter((r) => r.writer.state === 'read_only' || r.writer.state === 'secondary').length,
      inferred: rows.filter((r) => r.identity.match === 'inferred').length,
      secondary: rows.filter((r) => r.writer.state === 'secondary').length,
      unavailable: rows.filter((r) => r.fresh.availability === 'unavailable').length,
      stale: rows.filter((r) => r.fresh.availability === 'stale').length,
      ties: {
        waiting: ties.filter((t) => !t.chosen).length,
        lapsed: ties.filter((t) => t.lapsed).length,
        chosen: ties.filter((t) => t.chosen).length,
      },
      held: approvals.length,
    };
  }

  function rulesFor(value: string) {
    const held = approvals.flatMap((a) =>
      a.values
        .filter((v) => v.value === value)
        .map((v) => ({ rule: a.rule, name: a.name, scene: v.scene, held: true })),
    );
    if (!held.length && value === hallValue)
      return [{ rule: hallRule.rule, name: hallRule.name, scene: null, held: false }];
    return held;
  }

  function affected(values: string[], chosen?: string): WriterPreviewRule[] {
    const rules = new Map<string, WriterPreviewRule>();
    for (const value of values)
      for (const { rule, name } of rulesFor(value)) {
        const row = rules.get(rule) ?? { rule, name, effect: 'held', values: 0 };
        row.values++;
        if (value.split('.')[0] !== chosen) row.effect = 'refused';
        rules.set(rule, row);
      }
    return [...rules.values()];
  }

  function tied(ref: string) {
    return rows.filter((r) => 'tie' in r.writer && r.writer.tie === ref);
  }
  function choose(tie: WriterTie, choice: WriterPreviewInput['choose'], by: string) {
    const device = choice.kind === 'confirm' ? choice.device : null;
    tie.chosen = device ? { device, by, at: now() } : null;
    tie.state = device ? 'chosen' : 'waiting';
    tie.lapsed = false;
    for (const row of tied(tie.tie)) {
      row.writer =
        device === null
          ? { state: 'tie', tie: tie.tie }
          : device === row.device
            ? { state: 'chosen', tie: tie.tie }
            : { state: 'not_chosen', tie: tie.tie, writer: device };
      row.held = row.rules;
      for (const { rule, name, scene } of rulesFor(row.value)) {
        let approval = approvals.find((a) => a.rule === rule);
        if (!approval) {
          approval = { rule, name, values: [], valuesMore: 0, next: [] };
          approvals.push(approval);
        }
        const why = !device
          ? 'writer_unconfirmed'
          : device === row.device
            ? 'writer_changed'
            : 'another_writer';
        approval.values = approval.values.filter((v) => v.value !== row.value);
        approval.values.push({ value: row.value, scene, why });
        approval.next = !device
          ? ['choose_writer', 'check_rule', 'reapprove']
          : device === row.device
            ? ['check_rule', 'reapprove']
            : ['edit_rule', 'check_rule'];
      }
    }
    changed(false);
  }

  function channels(input: DeviceChannelsInput, owner: Owner): DeviceChannelsOutput {
    refresh();
    const revision = channelRevision;
    const { action } = input;
    switch (action) {
      case 'summary':
        return { status: action, summary: channelSummary() };
      case 'channels': {
        const matches = rows
          .filter(
            (r) =>
              (!input.writer || r.writer.state === input.writer) &&
              (!input.device || r.device === input.device) &&
              (!input.attention || attention(r)),
          )
          .sort(
            (a, b) =>
              Number(attention(b)) - Number(attention(a)) ||
              a.device.localeCompare(b.device) ||
              a.value.localeCompare(b.value),
          );
        return { status: action, ...channelPages.read(input, revision, 'rows', matches) };
      }
      case 'ties': {
        const ordered = ties
          .slice()
          .sort((a, b) => Number(b.lapsed) - Number(a.lapsed) || Number(!!a.chosen) - Number(!!b.chosen));
        return { status: action, ...channelPages.read(input, revision, 'ties', ordered) };
      }
      case 'approvals':
        return { status: action, ...channelPages.read(input, revision, 'approvals', approvals) };
      case 'channel': {
        const channel = rows.find((r) => r.value === input.value);
        if (!channel) return { status: 'refused', why: 'unknown_ref', revision };
        const { writer } = channel;
        const tie = 'tie' in writer ? (ties.find((t) => t.tie === writer.tie) ?? null) : null;
        return { status: action, revision, channel, tie, rules: rulesFor(channel.value), rulesMore: 0 };
      }
      case 'writer.preview': {
        const tie = ties.find((t) => t.tie === input.tie) ?? null;
        const check = writerPreviewCheck(input, { revision, tie });
        if (check.do === 'refuse') return { status: 'refused', why: check.why, revision };
        const chosen = input.choose.kind === 'confirm' ? input.choose.device : undefined;
        const values = tied(input.tie).map(({ value, device, identity, writer }) => {
          if (!('tie' in writer)) throw new Error('Missing tie');
          const after = !chosen ? 'tie' : device === chosen ? 'chosen' : 'not_chosen';
          return { value, device, gang: identity.gang, before: writer.state, after } as const;
        });
        const token = writers.preview(owner.person, revision, Date.parse(now()), input);
        if (!token.confirm) throw new Error('Missing writer token');
        return {
          status: 'preview',
          tie: input.tie,
          revision,
          choose: input.choose,
          values,
          valuesMore: 0,
          rules: affected(
            values.map((v) => v.value),
            chosen,
          ),
          rulesMore: 0,
          ...token,
        };
      }
      case 'writer.confirm': {
        const result = writers.confirm(owner.person, revision, Date.parse(now()), input);
        if (result.status === 'refused') return result;
        const { change, ...saved } = result;
        const tie = ties.find((t) => t.tie === change.tie);
        if (!tie) return { status: 'refused', why: 'unknown_ref', revision };
        if (!saved.again) choose(tie, change.choose, owner.name);
        return { ...saved, tie, summary: channelSummary() };
      }
    }
  }

  const inventory = {
    candidate: (id: string) => candidates.find((c) => c.candidate === id) ?? null,
    endpoint: (id: string) => endpoints.find((e) => e.endpoint === id) ?? null,
    connection: (id: string) => connections.find((c) => c.connection === id) ?? null,
    node: (id: string) => nodes.find((n) => n.node === id) ?? null,
    key: (id: string) => keys.find((k) => k.key === id) ?? null,
  };
  function pushSummary(): PushSummary {
    const counts: PushSummary['candidates'] = {
      ready: 0,
      unsupported: 0,
      ambiguous: 0,
      native_route: 0,
      unavailable: 0,
      changed: 0,
    };
    for (const { status } of candidates)
      if (status !== 'added') counts[status === 'stale' ? 'unavailable' : status]++;
    const live = endpoints.filter((e) => e.status === 'live').length;
    const waiting = endpoints.filter((e) => e.status === 'waiting' || e.status === 'settling').length;
    const mqtt = endpoints.filter((e) => e.family === 'mqtt').length;
    const budgets = PUSH_SUMMARY.capacity;
    return {
      revision: pushRevision,
      checked: now(),
      nodes: nodes.length,
      keys: keys.filter((k) => !k.node).length,
      connections: connections.map((c) => ({
        ...c,
        candidates: candidates.filter((row) => row.connection === c.connection).length,
        endpoints: endpoints.filter((row) => row.connection === c.connection).length,
      })),
      candidates: counts,
      endpoints: { live, waiting, stopped: endpoints.length - live - waiting },
      capacity: {
        mqtt: { ...budgets.mqtt, endpoints: mqtt },
        esphome: {
          ...budgets.esphome,
          endpoints: endpoints.length - mqtt,
          nodes: nodes.filter((n) => n.capacity.entities > 0).length,
        },
      },
    };
  }
  function touched(change: PushChange) {
    switch (change.kind) {
      case 'add':
        return [];
      case 'remove':
        return endpoints.filter((e) => change.endpoints.includes(e.endpoint));
      case 'connection.revoke':
        return endpoints.filter((e) => e.connection === change.connection);
      default:
        return endpoints.filter((e) => e.node === change.node);
    }
  }
  function additions(change: PushChange) {
    if (change.kind !== 'add') return [];
    return change.candidates.map(({ candidate, write }) => {
      const row = inventory.candidate(candidate);
      if (!row) throw new Error('Missing reviewed candidate');
      return { row, write };
    });
  }

  // A new subscription needs a report of its own. Advance the simulated encrypted handshake
  // and first live report separately, on the box clock, without replaying commands.
  const connecting = new Map<string, number>();
  const away = new Set<string>();
  const reports = new Map<string, number>();
  function status(e: PushEndpointRow, state: PushEndpointRow['status'], at?: string) {
    e.status = state;
    e.fresh = at ? { availability: 'available', at } : state === 'waiting' ? unknown : unavailable;
    for (const row of rows) if (e.values.includes(row.value)) row.fresh = e.fresh;
    for (const c of candidates) if (c.endpoint === e.endpoint) c.fresh = e.fresh;
  }
  function refresh() {
    const time = Date.parse(now());
    let updated = false;
    for (const n of nodes) {
      const due = connecting.get(n.node);
      if (due === undefined || time < due || !n.key) continue;
      connecting.delete(n.node);
      n.key.state = 'current';
      n.state = 'connected';
      n.since = new Date(due).toISOString();
      for (const c of candidates)
        if (c.node === n.node && c.status === 'unavailable') {
          c.status = 'ready';
          c.seen = n.since;
          c.fresh = { availability: 'available', at: n.since };
        }
      for (const e of endpoints)
        if (e.node === n.node) {
          status(e, 'waiting');
          reports.set(e.endpoint, due + 2000);
        }
      updated = true;
    }
    for (const e of endpoints) {
      const due = reports.get(e.endpoint);
      if (due === undefined || time < due) continue;
      reports.delete(e.endpoint);
      status(e, 'live', new Date(due).toISOString());
      updated = true;
    }
    if (updated) changed(true);
  }

  function apply(change: PushChange) {
    const time = Date.parse(now());
    const affectedEndpoints = touched(change);
    if (change.kind === 'add') {
      for (const { row, write } of additions(change)) {
        const { family, connection, node, name, type, unit } = row;
        const device = `push-${ref()}`;
        const fields =
          type === 'dimmer'
            ? ['on', 'level']
            : [type === 'sensor' ? 'temperature' : type === 'contact' ? 'open' : 'on'];
        const endpoint: PushEndpointRow = {
          endpoint: `pe_${ref()}`,
          family,
          connection,
          node,
          name,
          type,
          unit,
          device,
          values: fields.map((field) => `${device}.${field}`),
          write: write ? 'ask' : null,
          status: 'waiting',
          fresh: unknown,
          ignored: { retained: 0, stale: 0, early: 0, invalid: 0 },
          commands: { sent: 0, refused: 0 },
          added: now(),
        };
        endpoints.push(endpoint);
        row.endpoint = endpoint.endpoint;
        row.status = 'added';
        rows.push(...endpoint.values.map((value) => pushChannel(endpoint, value)));
        reports.set(endpoint.endpoint, time + 2000);
      }
    } else if (change.kind === 'remove') {
      for (const e of affectedEndpoints) {
        reports.delete(e.endpoint);
        const row = candidates.find((c) => c.endpoint === e.endpoint);
        if (row) {
          row.endpoint = null;
          row.status = row.fresh.availability === 'available' ? 'ready' : 'unavailable';
        }
        rows = rows.filter((r) => !e.values.includes(r.value));
        for (const a of approvals)
          for (const v of a.values)
            if (e.values.includes(v.value)) {
              v.why = 'device_removed';
              a.next = ['add_device', 'edit_rule', 'check_rule'];
            }
      }
      endpoints = endpoints.filter((e) => !affectedEndpoints.includes(e));
    } else {
      if (change.kind === 'connection.revoke') {
        const broker = inventory.connection(change.connection);
        if (!broker) throw new Error('Missing reviewed connection');
        broker.state = 'revoked';
        broker.since = null;
      } else {
        const node = inventory.node(change.node);
        if (!node) throw new Error('Missing reviewed node');
        node.since = null;
        connecting.delete(node.node);
        for (const key of keys) if (key.node === node.node) key.node = null;
        if (change.kind === 'key.set') {
          const key = inventory.key(change.key);
          if (!key) throw new Error('Missing reviewed key');
          key.node = node.node;
          node.state = 'connecting';
          node.key = { key: key.key, name: key.name, state: 'rotating' };
          connecting.set(node.node, time + 2000);
        } else if (node.key) {
          node.key.state = 'revoked';
          node.state = 'key_revoked';
        }
      }
      for (const candidate of candidates) {
        if (
          change.kind === 'connection.revoke'
            ? candidate.connection !== change.connection
            : candidate.node !== change.node
        )
          continue;
        candidate.fresh = unavailable;
        if (candidate.status === 'ready') candidate.status = 'unavailable';
      }
      for (const e of affectedEndpoints) {
        reports.delete(e.endpoint);
        status(e, change.kind === 'key.revoke' ? 'key_revoked' : 'offline');
      }
    }
    for (const node of nodes) {
      node.capacity.entities = endpoints.filter((e) => e.node === node.node).length;
    }
    changed(true);
  }

  function push(input: PushSetupInput, owner: Owner): PushSetupOutput {
    refresh();
    const revision = pushRevision;
    const { action } = input;
    switch (action) {
      case 'summary':
        return { status: action, summary: pushSummary() };
      case 'keys':
        return { status: action, ...pushPages.read(input, revision, 'keys', keys) };
      case 'nodes':
        return {
          status: action,
          ...pushPages.read(
            input,
            revision,
            'nodes',
            nodes.filter((n) => !away.has(n.node)),
          ),
        };
      case 'candidates': {
        const matches = candidates
          .filter(
            (c) =>
              !(c.node && away.has(c.node)) &&
              (!input.family || c.family === input.family) &&
              (!input.node || c.node === input.node) &&
              (!input.connection || c.connection === input.connection) &&
              (!input.status || c.status === input.status),
          )
          .sort(
            (a, b) =>
              Number(b.status === 'ready') - Number(a.status === 'ready') ||
              a.status.localeCompare(b.status) ||
              (a.connection ?? a.node ?? '').localeCompare(b.connection ?? b.node ?? '') ||
              a.name.localeCompare(b.name),
          );
        return { status: action, ...pushPages.read(input, revision, 'candidates', matches) };
      }
      case 'endpoints': {
        const matches = endpoints.filter(
          (e) =>
            (!input.family || e.family === input.family) &&
            (!input.node || e.node === input.node) &&
            (!input.status || e.status === input.status),
        );
        return { status: action, ...pushPages.read(input, revision, 'endpoints', matches) };
      }
      case 'preview': {
        const check = pushPreviewCheck(input, { revision, ...inventory });
        if (check.do === 'refuse') return { status: 'refused', why: check.why, revision };
        const { change } = input;
        const add = additions(change);
        const existing = touched(change);
        const budget = pushCapacityAfter(
          pushSummary().capacity,
          nodes.map((n) => n.capacity),
          {
            add: add.map((a) => a.row),
            remove: change.kind === 'remove' ? existing : [],
          },
        );
        const effects: PushPreviewEndpoint[] = add.map(({ row, write }) => ({
          candidate: row.candidate,
          endpoint: null,
          family: row.family,
          name: row.name,
          effect: 'add',
          write: write ? 'ask' : null,
        }));
        for (const { endpoint, family, name } of existing)
          effects.push({
            candidate: null,
            endpoint,
            family,
            name,
            effect:
              change.kind === 'remove'
                ? 'remove'
                : change.kind === 'key.set'
                  ? 'offline_until_key'
                  : 'offline',
            write: null,
          });
        return {
          status: 'preview',
          revision,
          change,
          fits: budget.fits,
          capacity: budget.capacity,
          nodes: [...budget.nodes],
          ...pushes.preview(owner.person, revision, Date.parse(now()), change, budget.fits),
          endpoints: effects,
          endpointsMore: 0,
          rules: affected(existing.flatMap((e) => e.values)),
          rulesMore: 0,
        };
      }
      case 'confirm': {
        const result = pushes.confirm(owner.person, revision, Date.parse(now()), input);
        if (result.status === 'refused') return result;
        const { change, ...saved } = result;
        if (!saved.again) apply(change);
        return { ...saved, summary: pushSummary() };
      }
    }
  }
  /** A node the owner connected in the app, with what it can do. It is there a moment after its connection is. */
  function addNode(name: string, ready: number): string {
    const node = `pn_${ref()}`;
    const [plug, reading] = PUSH_EXAMPLES.candidates.output.candidates;
    const since = now();
    nodes.push(
      PushNode.parse({
        node,
        name,
        state: 'connected',
        key: { key: `pk_${ref()}`, name, state: 'current' },
        since,
        capacity: { node, entities: 0, max: PUSH_EXAMPLES.nodes.output.nodes[0].capacity.max },
        candidates: ready,
      }),
    );
    for (let i = 0; i < ready; i++)
      candidates.push(
        PushCandidate.parse({
          ...(i === 0 ? plug : reading),
          family: 'esphome',
          connection: null,
          node,
          candidate: `pd_${ref()}`,
          name: i === 0 ? name : `${name} ${i + 1}`,
          status: 'ready',
          unsupported: [],
          unsupportedMore: 0,
          endpoint: null,
          seen: since,
          fresh: { availability: 'available', at: since },
        }),
      );
    changed(true);
    return node;
  }
  /** What the home has of a node. It stays, switched off, when only the node's connection goes. */
  const ofNode = (node: string) =>
    endpoints.filter((e) => e.node === node).map(({ device, name }) => ({ id: device, name }));
  /** The connection of a node the owner connected went, or came back with an undo. */
  function nodeThere(node: string, there: boolean) {
    if (there !== away.has(node)) return;
    if (there) away.delete(node);
    else away.add(node);
    for (const e of endpoints) if (e.node === node) status(e, there ? 'waiting' : 'removed');
    changed(true);
  }
  return { channels, push, addNode, ofNode, nodeThere };
}
