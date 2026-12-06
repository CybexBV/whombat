/**
 * The hosts service's events as realtime frames:
 *
 * - `hosts:<burrowId>` carries semantic server changes (`hosts.server` only when status, statusNote, alerts,
 *   guest counts, maintenance, agent connectivity/version, remoteControl, name, OS/platform, asksFirst or
 *   presence changed), plus `hosts.guest`, `hosts.alert`, `hosts.task`, `hosts.enrollment`, and `hosts.resync`.
 * - `hosts-metrics:<burrowId>` carries batched, ephemeral `hosts.metrics` deltas (CPU, memory, storage,
 *   temperature, uptime, lastSeen, cpu24h) only while at least one client subscribes to it (Servers / Server
 *   detail views), preventing idle telemetry chatter from waking background clients or rewriting `home.overview`.
 */
import { HostGuestState, type HostMetricDelta, type HostServer, type RealtimeEvent } from '@whombat/core';
import type { RealtimeBus } from '../realtime/bus';
import type { Logger } from '../services';
import { localizeHubJson } from './localize';
import { obj, toHostAlert } from './map';
import type { HostsChange, HostsService } from './service';

/** How often changed server rows are read and evaluated. */
export const SERVER_FLUSH_MS = 5_000;
/** Minimum cadence for batched live telemetry frames on `hosts-metrics:<burrowId>`. */
export const METRICS_FLUSH_MS = 10_000;
/** Maximum server updates per `hosts.metrics` frame (matches the protocol contract cap). */
const MAX_METRIC_BATCH = 200;

const STATES = new Set<string>(HostGuestState.options);

/**
 * Semantic fingerprint of a server row: excludes live telemetry that changes every 10 s
 * (`lastSeen`, `uptimeS`, `cpuPct`, `memory`, `storage`, `temperature`, `diskWearMaxPct`, `cpu24h`).
 */
function semanticSignature(s: HostServer | null): string {
  if (!s) return 'gone';
  const {
    lastSeen: _seen,
    uptimeS: _uptime,
    cpuPct: _cpu,
    memory: _mem,
    storage: _storage,
    temperature: _temp,
    diskWearMaxPct: _wear,
    cpu24h: _cpu24h,
    ...semantic
  } = s;
  return JSON.stringify(semantic);
}

/** Live telemetry fingerprint for `hosts.metrics` deltas. */
function metricsSignature(s: HostServer): string {
  return JSON.stringify([
    s.cpuPct,
    s.memory,
    s.storage,
    s.temperature,
    s.uptimeS ?? null,
    s.diskWearMaxPct ?? null,
    s.lastSeen,
    s.cpu24h,
  ]);
}

function toMetricDelta(s: HostServer, includeCpu24h: boolean): HostMetricDelta {
  return {
    serverId: s.id,
    cpuPct: s.cpuPct,
    memory: s.memory,
    storage: s.storage,
    temperature: s.temperature,
    ...(s.uptimeS !== undefined ? { uptimeS: s.uptimeS } : {}),
    ...(s.diskWearMaxPct !== undefined ? { diskWearMaxPct: s.diskWearMaxPct } : {}),
    lastSeen: s.lastSeen,
    ...(includeCpu24h && s.cpu24h?.length ? { cpu24h: s.cpu24h } : {}),
  };
}

/** The task frame of an `action.finished` / `task.finished` event. */
export function taskFrame(change: Extract<HostsChange, { kind: 'task' }>): RealtimeEvent | null {
  const d = change.data;
  const result = d.result === 'ok' || d.result === 'warning' || d.result === 'error' ? d.result : 'error';
  const action = d.event === 'action.finished';
  const id = action ? d.action_id : d.task;
  if (typeof id !== 'string' || !id) return null;
  return {
    type: 'hosts.task',
    serverId: change.serverId,
    guestId: change.guestId,
    ...(action ? { actionId: id } : { taskId: id }),
    op: typeof (action ? d.action : d.op) === 'string' ? ((action ? d.action : d.op) as string) : 'task',
    result,
    message: typeof d.message === 'string' && d.message ? d.message.slice(0, 500) : null,
  };
}

export class HostsRealtime {
  #dirty = new Set<string>();
  #pendingMetrics = new Set<string>();
  #sentSemantic = new Map<string, string>();
  #sentMetrics = new Map<string, string>();
  #sentCpu24h = new Map<string, string>();
  #lastMetricsAt = 0;
  #timer: NodeJS.Timeout | null = null;
  #metricsTimer: NodeJS.Timeout | null = null;
  #off: (() => void) | null = null;
  #flushing: Promise<void> | null = null;

  constructor(
    private readonly hosts: HostsService,
    private readonly bus: RealtimeBus,
    private readonly log: () => Logger,
    private readonly flushMs = SERVER_FLUSH_MS,
    private readonly metricsFlushMs = METRICS_FLUSH_MS,
  ) {}

  start(): void {
    if (this.#off || !this.hosts.present) return;
    this.#off = this.hosts.onChange((c) => void this.#on(c));
  }

  close(): void {
    this.#off?.();
    this.#off = null;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#metricsTimer) clearTimeout(this.#metricsTimer);
    this.#metricsTimer = null;
    this.#pendingMetrics.clear();
  }

  async #publish(event: RealtimeEvent, topicKind: 'hosts' | 'hosts-metrics' = 'hosts'): Promise<void> {
    const burrowId = await this.hosts.homeBurrowId();
    if (!burrowId) return;
    this.bus.publish({
      topic: `${topicKind}:${burrowId}`,
      event,
      eventId: null,
      at: new Date().toISOString(),
      outboxId: null,
    });
  }

  async #on(c: HostsChange): Promise<void> {
    try {
      switch (c.kind) {
        case 'server':
          if (c.event === 'server.disk_usage' || c.event === 'whombat.asks_changed') {
            this.#sentSemantic.delete(c.serverId);
          }
          this.#dirty.add(c.serverId);
          this.#schedule();
          return;
        case 'guest':
          if (c.state && STATES.has(c.state))
            await this.#publish({
              type: 'hosts.guest',
              serverId: c.serverId,
              guestId: c.guestId,
              state: c.state as HostGuestState,
            });
          this.#dirty.add(c.serverId);
          this.#schedule();
          return;
        case 'alert':
          // With its quiet, as the page reads it: “Ignored by Mara until it’s back online”.
          await this.#publish({
            type: 'hosts.alert',
            alert: await this.hosts.withQuiet(
              toHostAlert(localizeHubJson(c.alert, await this.hosts.locale())),
            ),
          });
          if (typeof obj(c.alert).server === 'string' && obj(c.alert).server) {
            this.#dirty.add(obj(c.alert).server as string);
            this.#schedule();
          }
          return;
        case 'task': {
          const frame = taskFrame(c);
          if (frame) await this.#publish(frame);
          return;
        }
        case 'enrollment':
          await this.#publish({
            type: 'hosts.enrollment',
            enrollmentId: c.id,
            hostname: c.hostname,
          });
          return;
        case 'fleet':
        case 'resync':
          this.#sentSemantic.clear();
          this.#sentMetrics.clear();
          this.#sentCpu24h.clear();
          this.#pendingMetrics.clear();
          await this.#publish({ type: 'hosts.resync' });
          return;
      }
    } catch (err) {
      this.log().warn({ err: String(err) }, 'hosts: a realtime frame was not sent');
    }
  }

  #schedule(): void {
    if (this.#timer || !this.#off) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      // A later flush may already wait on this one and stand in its place: only this flush's own mark is cleared.
      const flushing = this.flush().finally(() => {
        if (this.#flushing === flushing) this.#flushing = null;
      });
      this.#flushing = flushing;
    }, this.flushMs);
    this.#timer.unref?.();
  }

  #scheduleMetrics(delayMs: number): void {
    if (this.#metricsTimer || !this.#off) return;
    this.#metricsTimer = setTimeout(
      () => {
        this.#metricsTimer = null;
        const flushing = this.flush().finally(() => {
          if (this.#flushing === flushing) this.#flushing = null;
        });
        this.#flushing = flushing;
      },
      Math.max(10, delayMs),
    );
    this.#metricsTimer.unref?.();
  }

  /** Reads the fleet once and sends semantic `hosts.server` changes and (when subscribed) batched `hosts.metrics`. */
  async flush(): Promise<void> {
    if (this.#flushing) await this.#flushing;
    const ids = [...this.#dirty];
    this.#dirty.clear();
    const pendingMetricIds = [...this.#pendingMetrics];
    if (ids.length === 0 && pendingMetricIds.length === 0) return;
    try {
      const burrowId = await this.hosts.homeBurrowId();
      const hostsTopic = burrowId ? `hosts:${burrowId}` : null;
      const metricsTopic = burrowId ? `hosts-metrics:${burrowId}` : null;
      const hasMetricsListeners =
        metricsTopic !== null && (this.bus.hasTopicSubscribers?.(metricsTopic) ?? false);
      const hasLegacyHostsListeners =
        hostsTopic !== null && (this.bus.hasLegacySubscribers?.(hostsTopic) ?? false);
      const wantMetrics = hasMetricsListeners || hasLegacyHostsListeners;
      if (!wantMetrics) {
        this.#pendingMetrics.clear();
        if (this.#metricsTimer) {
          clearTimeout(this.#metricsTimer);
          this.#metricsTimer = null;
        }
        if (ids.length === 0) return;
      }
      let fleet = await this.hosts.fleet(undefined, { includeSeries: wantMetrics });
      const semanticChangedIds: string[] = [];
      for (const id of ids) {
        const row = fleet.servers.find((s) => s.id === id) ?? null;
        if (this.#sentSemantic.get(id) !== semanticSignature(row)) {
          semanticChangedIds.push(id);
        }
      }
      // Semantic `hosts.server` frames are rare; when `includeSeries: false` left `cpu24h` empty, fetch real
      // sparklines once so neither 5.103 nor 5.102 clients wipe cached sparklines.
      const needsSeries =
        semanticChangedIds.length > 0 &&
        !wantMetrics &&
        semanticChangedIds.some((id) => {
          const r = fleet.servers.find((s) => s.id === id);
          return r && Array.isArray(r.cpu24h) && r.cpu24h.length === 0;
        });
      if (needsSeries) {
        fleet = await this.hosts.fleet(undefined, { includeSeries: true });
      }
      const semanticSet = new Set(semanticChangedIds);
      for (const id of semanticChangedIds) {
        const row = fleet.servers.find((s) => s.id === id) ?? null;
        this.#sentSemantic.set(id, semanticSignature(row));
        this.#pendingMetrics.delete(id);
        if (row) {
          this.#sentMetrics.set(id, metricsSignature(row));
          if (row.cpu24h?.length) this.#sentCpu24h.set(id, JSON.stringify(row.cpu24h));
        } else {
          this.#sentMetrics.delete(id);
          this.#sentCpu24h.delete(id);
        }
        await this.#publish({ type: 'hosts.server', serverId: id, server: row }, 'hosts');
      }
      if (!wantMetrics) return;
      const metricCandidates = new Set<string>(pendingMetricIds);
      for (const id of ids) {
        if (!semanticSet.has(id)) metricCandidates.add(id);
      }
      const changedRows: { id: string; sig: string; row: HostServer }[] = [];
      for (const id of metricCandidates) {
        const row = fleet.servers.find((s) => s.id === id) ?? null;
        if (!row) {
          this.#pendingMetrics.delete(id);
          continue;
        }
        const metSig = metricsSignature(row);
        if (this.#sentMetrics.get(id) !== metSig) {
          changedRows.push({ id, sig: metSig, row });
        } else {
          this.#pendingMetrics.delete(id);
        }
      }
      if (changedRows.length === 0) return;
      const now = Date.now();
      const elapsed = now - this.#lastMetricsAt;
      if (elapsed >= this.metricsFlushMs) {
        this.#lastMetricsAt = now;
        const metricDeltas: HostMetricDelta[] = [];
        for (const item of changedRows) {
          this.#sentMetrics.set(item.id, item.sig);
          this.#pendingMetrics.delete(item.id);
          if (hasMetricsListeners) {
            const seriesSig = item.row.cpu24h?.length ? JSON.stringify(item.row.cpu24h) : null;
            const seriesChanged = seriesSig !== null && this.#sentCpu24h.get(item.id) !== seriesSig;
            if (seriesChanged && seriesSig !== null) this.#sentCpu24h.set(item.id, seriesSig);
            metricDeltas.push(toMetricDelta(item.row, seriesChanged));
          }
        }
        if (hasMetricsListeners && metricDeltas.length > 0) {
          for (let i = 0; i < metricDeltas.length; i += MAX_METRIC_BATCH) {
            await this.#publish(
              { type: 'hosts.metrics', updates: metricDeltas.slice(i, i + MAX_METRIC_BATCH) },
              'hosts-metrics',
            );
          }
        }
        // Keep pre-5.103 apps live on the Servers page by emitting throttled `hosts.server` updates only
        // while at least one legacy session subscribes to `hosts:<burrowId>`.
        if (hasLegacyHostsListeners) {
          for (const item of changedRows) {
            await this.#publish({ type: 'hosts.server', serverId: item.id, server: item.row }, 'hosts');
          }
        }
      } else {
        // Keep throttled metric changes pending and flush them when the cadence window opens.
        for (const item of changedRows) this.#pendingMetrics.add(item.id);
        this.#scheduleMetrics(this.metricsFlushMs - elapsed);
      }
    } catch (err) {
      // The service didn't answer: these rows go out with the next change.
      for (const id of ids) this.#dirty.add(id);
      this.log().debug({ err: String(err) }, 'hosts: server rows not read for realtime');
    }
  }
}
