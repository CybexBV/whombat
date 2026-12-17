/** Linden Lane's inspectable inventory is smaller than the example summary. Count only the rows we show. */
import {
  ENTITY_BASELINE_CONFIRM_SECONDS,
  ENTITY_CLASSES,
  ENTITY_TIERS,
  type EntityBaselinePreview,
  type EntityEarlierScore,
  type EntityQueueBucket,
  type EntityRefusal,
  type EntityRequirement,
  EntityRow,
  type EntityScore,
  EntitySummary,
  entityBaselineConfirmCheck,
  entityBaselinePreviewCheck,
  entityIndependentNeeded,
  entityPercentBp,
  type HomeRoute,
  type MigrationEntitiesInput as Input,
  migrationEntitiesRouteAllowed,
  type MigrationEntitiesOutput as Output,
} from '@whombat/home-api/v2';
import { ENTITY_REFS, ENTITY_ROWS, ENTITY_EXAMPLES as examples } from '@whombat/home-api/v2/examples';

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const token = () => Array.from(random(32), (b) => b.toString(16).padStart(2, '0')).join('');
const changed = (r: EntityRow) => r.version !== r.baseline;
const maxAgeSeconds = 3600;
const capabilities = { read: 'state', event: 'state_change', freshness: 'availability', write: 'power' };

function inventory(at: (time: string) => string) {
  const safety = examples.queue.output.buckets[1];
  const rows = [
    ...examples.entries.output.rows,
    {
      ...ENTITY_ROWS.compatibility,
      name: 'Garden gate lock',
      safety: true,
      tier: safety.tier,
      platform: safety.platform,
      domain: safety.domain,
      phase: safety.phase,
      gap: safety.gap,
      blockers: [safety.blocker],
      unsupported: safety.unsupported,
      locality: { inherent: 'local', operating: 'none' },
      routines: 1,
      requirements: {
        ...ENTITY_ROWS.compatibility.requirements,
        write: { required: 1, ready: 0, proven: 0 },
      },
    },
    {
      ...ENTITY_ROWS.appSensor,
      name: 'Workshop meter',
      family: 'broker',
      track: 'broker',
      platform: 'mqtt',
      gap: 'unsupported_field_type',
      blockers: ['unsupported_field_type'],
      unsupported: ['field_type'],
    },
  ];
  return rows
    .map((source) => {
      const row = EntityRow.parse({
        ...source,
        entry: `ec_${Array.from(random(16), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('')}`,
        proof: { ...source.proof, at: source.proof.at && at(source.proof.at) },
      });
      const unit: EntityRequirement['unit'] =
        source.entry === ENTITY_REFS.hallTemperature
          ? '°C'
          : source === ENTITY_ROWS.stale || source === ENTITY_ROWS.appSensor
            ? '%'
            : null;
      return { row, unit };
    })
    .sort(
      (a, b) =>
        Number(a.row.stage === 'independent') - Number(b.row.stage === 'independent') ||
        ENTITY_TIERS.indexOf(a.row.tier) - ENTITY_TIERS.indexOf(b.row.tier),
    );
}

type Item = ReturnType<typeof inventory>[number];

function requirements({ row, unit }: Item): EntityRequirement[] {
  if (row.family === 'event_input')
    return examples.entry.output.requirements.map((r) => ({
      ...r,
      proof: changed(row) ? 'stale' : 'missing',
    }));
  const result: EntityRequirement[] = [];
  for (const kind of ENTITY_CLASSES) {
    const count = row.requirements[kind];
    for (let i = 0; i < count.required; i++) {
      const reading = kind === 'read';
      result.push({
        class: kind,
        capability: i ? 'level' : capabilities[kind],
        valueType: reading ? row.fieldType : i ? 'number' : 'boolean',
        unit: reading ? unit : i ? '%' : null,
        maxAgeSeconds: reading || kind === 'freshness' ? maxAgeSeconds : null,
        maxLatencyMs: kind === 'event' || kind === 'write' ? 2000 : null,
        local:
          i < count.ready
            ? 'ok'
            : row.unsupported.length
              ? 'unsupported'
              : row.blockers.includes('stale_reading')
                ? 'stale'
                : 'missing',
        proof: i < count.proven ? 'passed' : row.proof.at ? 'stale' : 'missing',
      });
    }
  }
  return result;
}

// Each pending row in this inventory has a distinct bucket. A missing write counts the entry once.
function bucket({ row: r }: Item): EntityQueueBucket[] {
  const blocker = r.blockers[0];
  if (r.gap === 'none' || !blocker) return [];
  const missing = (kind: keyof EntityRow['requirements']) =>
    Number(r.requirements[kind].proven < r.requirements[kind].required);
  return [
    {
      tier: r.tier,
      family: r.family,
      track: r.track,
      platform: r.platform,
      domain: r.domain,
      gap: r.gap,
      phase: r.phase,
      blocker,
      locality: r.locality.inherent,
      unsupported: r.unsupported,
      entries: 1,
      enabled: Number(r.enabled.frozen === true),
      disabled: Number(r.enabled.frozen === false),
      essentialTasks: r.essentialTasks,
      routinesUnblocked: 0,
      routinesTouched: r.routines,
      dashboards: r.dashboards,
      missing: {
        read: missing('read'),
        event: missing('event'),
        write: missing('write'),
        freshness: missing('freshness'),
      },
    },
  ];
}

function tally(items: Item[], baseline: EntityScore['baseline'], summary: EntitySummary): EntityScore {
  const { current, unsupported, tracks } = summary;
  const quality = {
    missing: 0,
    conflicting: 0,
    invalid: 0,
    changed: 0,
    notInBaseline: 0,
    compatibilityOnly: 0,
    emptyWidget: 0,
    staleReading: 0,
    unavailableApi: 0,
  };
  for (const { row: r } of items) {
    current.total++;
    current.present++;
    current.stages[r.stage]++;
    if (changed(r)) current.changed++;
    if (r.stage === 'independent') current.independent++;
    const primary = r.unsupported[0];
    if (primary) {
      unsupported.any++;
      unsupported.primary[primary]++;
      for (const kind of r.unsupported) {
        unsupported.overlapping[kind]++;
        if (kind === 'field_type')
          unsupported.fieldTypes.push({ fieldType: r.fieldType, why: 'unit', entries: 1 });
        else unsupported.platforms.push({ kind, platform: r.platform, entries: 1 });
      }
    }
    const track = tracks.find((t) => t.track === r.track);
    if (!track) throw new Error('Missing inventory track');
    track.total++;
    if (r.essentialTasks) track.essential++;
    if (r.routines) track.routines++;
    if (primary) track.unsupported++;
    if (r.gap === 'none') track.independent++;
    else {
      track.remaining++;
      track.gaps[r.gap] = (track.gaps[r.gap] ?? 0) + 1;
      for (const blocker of r.blockers) {
        const prior = track.blockers.find((b) => b.blocker === blocker);
        if (prior) prior.entries++;
        else track.blockers.push({ blocker, entries: 1 });
      }
    }
    if (r.blockers.includes('stale_reading')) quality.staleReading++;
    if (r.blockers.includes('compatibility_only')) quality.compatibilityOnly++;
  }
  current.unsupported = { any: unsupported.any, ...unsupported.overlapping };
  quality.changed = current.changed;
  const { total, present, absent, independent, stages } = current;
  const needed = entityIndependentNeeded(total);
  return {
    baseline,
    complete: true,
    total,
    present,
    absent,
    independent,
    stages,
    unsupported: current.unsupported,
    needed,
    remaining: Math.max(0, needed - independent),
    percentBp: entityPercentBp(total, independent, true),
    met: independent >= needed,
    truncated: false,
    includeProblems: 0,
    quality,
    // These example entries are all enabled. Only the local thermometer has independent observations.
    enabled: { enabled: total, disabled: 0, unknown: 0, disabledIndependent: 0 },
    independentBy: { local: independent, internet: 0, vendor_account: 0, unknown: 0 },
  };
}

function previous(score: EntityScore, superseded: string): EntityEarlierScore {
  const {
    baseline: { version, frozen, inventory },
    truncated,
    includeProblems,
    quality,
    enabled,
    independentBy,
    ...tally
  } = score;
  return { ...tally, baseline: { version, frozen, inventory, superseded } };
}

export function createDemoEntities(now: () => number, imported: boolean) {
  const sample = examples.summary.output.summary;
  let revision = 0;
  let readingExpires = 0;
  let items: Item[] = [];
  let baseline: EntityScore['baseline'] | null = null;
  let earlier: EntityEarlierScore | null = null;
  let source: EntitySummary['inventory'] = null;
  const previews = new Map<
    string,
    { person: string; revision: number; confirm: string; expires: number; preview: EntityBaselinePreview }
  >();
  const receipts = new Map<string, { confirm: string; baseline: number }>();
  const cursors = new Map<string, { query: string; offset: number }>();

  function bringIn() {
    if (source) return;
    const delta = now() - Date.parse(sample.checked);
    const shift = (time: string) => new Date(Date.parse(time) + delta).toISOString();
    source = { ...sample.inventory, read: shift(sample.inventory.read) };
    baseline = { ...sample.score.baseline, frozen: shift(sample.score.baseline.frozen) };
    items = inventory(shift);
    // At the first freeze the same inventory had only been identified, with no observations.
    const first = sample.earlier.baseline;
    const total = items.length;
    const needed = entityIndependentNeeded(total);
    earlier = {
      baseline: { ...first, frozen: shift(first.frozen), superseded: baseline.frozen },
      total,
      present: total,
      absent: 0,
      independent: 0,
      complete: true,
      needed,
      remaining: needed,
      percentBp: 0,
      met: false,
      stages: { identified: total, bound: 0, locally_ready: 0, verified: 0, independent: 0 },
      unsupported: { any: 0, hardware: 0, account: 0, field_type: 0, ha_only: 0 },
    };
    readingExpires = now() + maxAgeSeconds * 1000;
    revision = Math.max(sample.revision, revision + 1);
    cursors.clear();
  }
  if (imported) bringIn();

  function summary(checked: string): EntitySummary {
    const s = EntitySummary.parse({
      ...examples.summaryFresh.output.summary,
      revision,
      checked,
      inventory: source,
    });
    s.earlier = earlier;
    if (baseline) {
      s.score = tally(items, baseline, s);
      s.observer.trusted = true;
      const buckets = items.flatMap(bucket).length;
      s.queue = { buckets, entries: buckets };
    }
    return s;
  }

  function answer(input: Input, route: HomeRoute, person: string): Output {
    const time = now();
    // The sample has a single fresh local reading at startup. No device refreshes it in a demo.
    if (readingExpires && time >= readingExpires) {
      const reading = items.find((i) => i.row.values.includes('hall-climate.temperature'));
      if (reading) {
        const { row } = reading;
        row.stage = 'bound';
        row.gap = 'unhealthy_or_unavailable';
        row.proof.fresh = false;
        row.blockers = ['stale_reading', 'evidence_stale'];
        for (const count of Object.values(row.requirements)) count.ready = count.proven = 0;
        items.unshift(...items.splice(items.indexOf(reading), 1));
        revision++;
        cursors.clear();
      }
      readingExpires = 0;
    }
    const checked = new Date(time).toISOString();
    const refuse = (why: EntityRefusal): Output => ({ status: 'refused', why, revision });
    if (!migrationEntitiesRouteAllowed(route, input)) return refuse('route');
    const find = (ref: string) => items.find((i) => i.row.entry === ref);
    switch (input.action) {
      case 'summary':
        return { status: 'summary', summary: summary(checked) };
      case 'entry': {
        const item = find(input.entry);
        return item
          ? {
              status: 'entry',
              revision,
              row: item.row,
              blockers: item.row.blockers,
              requirements: requirements(item),
              requirementsMore: 0,
            }
          : refuse('unknown_ref');
      }
      case 'queue':
      case 'entries': {
        const { after, limit, ...filters } = input;
        const query = JSON.stringify([person, filters]);
        const cursor = after && cursors.get(after);
        if (after && (!cursor || cursor.query !== query)) return refuse('stale');
        const start = cursor ? cursor.offset : 0;
        const end = start + limit;
        const next = (length: number) => {
          if (end >= length) return null;
          for (const [key, c] of cursors) if (c.query === query && c.offset === end) return key;
          const key = token();
          cursors.set(key, { query, offset: end });
          return key;
        };
        const matching = items.filter(
          ({ row: r }) => (!input.tier || input.tier === r.tier) && (!input.track || input.track === r.track),
        );
        if (input.action === 'queue') {
          const buckets = matching.flatMap(bucket);
          return {
            status: 'queue',
            revision,
            buckets: buckets.slice(start, end),
            next: next(buckets.length),
          };
        }
        const rows = matching
          .map((i) => i.row)
          .filter(
            (r) =>
              (!input.stage || r.stage === input.stage) &&
              (!input.family || r.family === input.family) &&
              (!input.gap || r.gap === input.gap) &&
              (!input.unsupported || r.unsupported.includes(input.unsupported)) &&
              (!input.changed || changed(r)) &&
              (!input.essential || r.essentialTasks > 0),
          );
        return { status: 'entries', revision, rows: rows.slice(start, end), next: next(rows.length) };
      }
      case 'baseline.preview': {
        const waiting = items.filter((i) => changed(i.row));
        const check = entityBaselinePreviewCheck(input, {
          revision,
          entries: source ? items.length : null,
          baseline: baseline?.version ?? null,
          waiting: waiting.length,
          entry: (ref) => find(ref)?.row ?? null,
        });
        if (check.do === 'refuse') return refuse(check.why);
        const confirm = token();
        const expires = time + ENTITY_BASELINE_CONFIRM_SECONDS * 1000;
        const restart = input.accept.kind === 'freeze' ? waiting.length : input.accept.entries.length;
        const preview: EntityBaselinePreview = {
          status: 'preview',
          revision,
          accept: input.accept,
          confirm,
          expires: new Date(expires).toISOString(),
          baseline: { from: baseline?.version ?? null, to: (baseline?.version ?? 0) + 1 },
          entries: items.length,
          restart,
          differences: { added: 0, removed: 0, changed: restart, enabledChanged: 0 },
          complete: true,
          keeps: summary(checked).score,
        };
        for (const [key, p] of previews) if (p.expires <= time) previews.delete(key);
        previews.set(confirm, { person, revision, confirm, expires, preview });
        return preview;
      }
      case 'baseline.confirm': {
        const { confirm, request } = input;
        const key = `${person}:${request}`;
        const prior = receipts.get(key);
        const pending = previews.get(confirm) ?? null;
        const check = entityBaselineConfirmCheck(input, {
          now: time,
          person,
          revision,
          pending,
          earlier: prior?.confirm ?? null,
        });
        if (check.do === 'refuse') return refuse(check.why);
        if (prior)
          return {
            status: 'saved',
            request,
            again: true,
            baseline: prior.baseline,
            summary: summary(checked),
          };
        if (!pending || !source) return refuse('unknown_confirm');
        const {
          accept,
          keeps,
          baseline: { to },
        } = pending.preview;
        earlier = keeps && previous(keeps, checked);
        for (const { row } of items) {
          // An observation proves only the version of the list it was made against.
          const accepted =
            changed(row) && (accept.kind === 'freeze' || accept.entries.some((e) => e.entry === row.entry));
          if (accepted) row.baseline = row.version;
          if (row.stage === 'independent' || row.stage === 'verified') row.stage = 'locally_ready';
          else if (!accepted) continue;
          row.blockers = ['no_evidence'];
          row.gap = 'awaiting_independent_evidence';
          row.proof = { at: null, fresh: false };
          for (const kind of ENTITY_CLASSES) row.requirements[kind].proven = 0;
        }
        baseline = { version: to, frozen: checked, by: 'owner', inventory: source.version };
        revision++;
        cursors.clear();
        previews.delete(confirm);
        receipts.set(key, { confirm, baseline: to });
        return { status: 'saved', request, again: false, baseline: to, summary: summary(checked) };
      }
    }
  }
  return {
    answer,
    bringIn,
    clear() {
      source = null;
      readingExpires = 0;
      baseline = null;
      earlier = null;
      items = [];
      revision++;
      cursors.clear();
      previews.clear();
      receipts.clear();
    },
  };
}
