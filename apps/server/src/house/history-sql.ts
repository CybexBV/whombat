/**
 * The SQL that rolls House's 5-minute history rows up into hours, shared by the recorder (which writes an hourly row
 * once its hour is over) and the reads (which show the hour that isn't over yet from its 5-minute rows).
 *
 * An hour's row is: the mean weighted by the time each 5-minute row covered, the widest min and max, the change,
 * samples and covered time added up, and the newest state and sum. Only the rows of the hour's newest unit and kind
 * count, so a sensor that changed unit never mixes two in one hour. Hours are whole UTC hours, as the buckets are.
 */
import { type SQL, sql } from 'drizzle-orm';

const HOUR_OF = sql.raw(`date_trunc('hour', h.bucket_start AT TIME ZONE 'UTC')`);

/**
 * A moment as an SQL value. Raw statements get no column type to map a `Date` with, and the driver takes text only.
 */
export function tsParam(at: Date | number): SQL {
  return sql`${new Date(at).toISOString()}::timestamptz`;
}

/** `ids` as an SQL list for `IN (…)`. */
export function idList(ids: readonly string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

/**
 * The hourly rows made from `house_history_short` rows (aliased `h` in `where`), one per capability and hour, with
 * the columns of `house_history_hourly` in its order: capability_id, bucket_start, stat_kind, unit, mean, min, max,
 * sum, state, change, samples, covered_ms, origin.
 */
export function rolledUpShortRows(where: SQL): SQL {
  return sql`
    SELECT s.capability_id,
           (s.hour AT TIME ZONE 'UTC') AS bucket_start,
           min(s.last_kind) AS stat_kind,
           min(s.last_unit) AS unit,
           sum(s.mean * GREATEST(s.covered_ms, 1)) FILTER (WHERE s.mean IS NOT NULL)
             / NULLIF(sum(GREATEST(s.covered_ms, 1)) FILTER (WHERE s.mean IS NOT NULL), 0) AS mean,
           min(s.min) AS min,
           max(s.max) AS max,
           (array_agg(s.sum ORDER BY s.bucket_start DESC) FILTER (WHERE s.sum IS NOT NULL))[1] AS sum,
           (array_agg(s.state ORDER BY s.bucket_start DESC) FILTER (WHERE s.state IS NOT NULL))[1] AS state,
           sum(s.change) AS change,
           sum(s.samples)::int AS samples,
           LEAST(sum(s.covered_ms), 3600000)::int AS covered_ms,
           'whombat'::text AS origin
      FROM (
        SELECT h.*, ${HOUR_OF} AS hour,
               first_value(h.unit) OVER w AS last_unit,
               first_value(h.stat_kind) OVER w AS last_kind
          FROM house_history_short h
         WHERE ${where}
        WINDOW w AS (PARTITION BY h.capability_id, ${HOUR_OF} ORDER BY h.bucket_start DESC)
      ) s
     WHERE s.unit = s.last_unit AND s.stat_kind = s.last_kind
     GROUP BY s.capability_id, s.hour`;
}

/**
 * Writes the hourly rows of every capability's 5-minute rows in `[fromMs, toMs)` (whole hours). `onlyMissing` fills an
 * hour that has no row of Whombat's own and replaces an imported one; otherwise an hour is made again from its 5-minute
 * rows, whatever it held.
 */
export function rollUpHoursStatement(fromMs: number, toMs: number, now: Date, onlyMissing: boolean): SQL {
  const where = sql`h.bucket_start >= ${tsParam(fromMs)} AND h.bucket_start < ${tsParam(toMs)}`;
  return sql`
    INSERT INTO house_history_hourly
      (capability_id, bucket_start, stat_kind, unit, mean, min, max, sum, state, change, samples, covered_ms, origin,
       updated_at)
    SELECT r.*, ${tsParam(now)} FROM (${rolledUpShortRows(where)}) r
    ON CONFLICT (capability_id, bucket_start) DO UPDATE SET
      stat_kind = excluded.stat_kind,
      unit = excluded.unit,
      mean = excluded.mean,
      min = excluded.min,
      max = excluded.max,
      sum = excluded.sum,
      state = excluded.state,
      change = excluded.change,
      samples = excluded.samples,
      covered_ms = excluded.covered_ms,
      origin = 'whombat',
      updated_at = excluded.updated_at
    ${onlyMissing ? sql`WHERE house_history_hourly.origin = 'ha_import'` : sql``}`;
}

/**
 * The hourly rows of `capIds` in `[from, to)`: the stored ones, and for the hours from `liveFrom` on that have no
 * stored row yet (the hour that isn't over, and the one before it for the minute until it is written) the ones made
 * from their 5-minute rows. A subquery with the columns of `house_history_hourly`, without `updated_at`.
 */
export function hourlyWithLiveRows(capIds: readonly string[], from: Date, to: Date, liveFrom: Date): SQL {
  const ids = idList(capIds);
  const liveStart = liveFrom.getTime() > from.getTime() ? liveFrom : from;
  return sql`(
    SELECT capability_id, bucket_start, stat_kind, unit, mean, min, max, sum, state, change, samples, covered_ms,
           origin
      FROM house_history_hourly
     WHERE capability_id IN (${ids}) AND bucket_start >= ${tsParam(from)} AND bucket_start < ${tsParam(to)}
    UNION ALL
    ${rolledUpShortRows(sql`h.capability_id IN (${ids}) AND h.bucket_start >= ${tsParam(liveStart)} AND h.bucket_start < ${tsParam(to)}
      AND NOT EXISTS (
        SELECT 1 FROM house_history_hourly x
         WHERE x.capability_id = h.capability_id
           AND x.bucket_start = (${HOUR_OF} AT TIME ZONE 'UTC'))`)}
  )`;
}

/** One row of `counterBaselinesStatement`: a capability's newest 5-minute row and newest hourly row of Whombat's own. */
export type CounterBaselineRow = {
  capability_id: string;
  short_ms: number | null;
  short_kind: string | null;
  short_state: number | null;
  short_sum: number | null;
  hourly_ms: number | null;
  hourly_kind: string | null;
  hourly_state: number | null;
  hourly_sum: number | null;
};

/**
 * The newest 5-minute row and the newest hourly row Whombat recorded itself of each capability in `ids`, one row per
 * capability. Each is read from the end of the key index, so a start takes as long after ten years as after one day.
 * An imported hour doesn't count: its state is Home Assistant's counter, not the one the device counts on now.
 */
export function counterBaselinesStatement(ids: readonly string[]): SQL {
  return sql`
    SELECT c.id AS capability_id,
           (extract(epoch FROM s.bucket_start) * 1000)::float8 AS short_ms, s.stat_kind AS short_kind,
           s.state AS short_state, s.sum AS short_sum,
           (extract(epoch FROM h.bucket_start) * 1000)::float8 AS hourly_ms, h.stat_kind AS hourly_kind,
           h.state AS hourly_state, h.sum AS hourly_sum
      FROM unnest(ARRAY[${idList(ids)}]::text[]) AS c(id)
      LEFT JOIN LATERAL (
        SELECT bucket_start, stat_kind, state, sum FROM house_history_short
         WHERE capability_id = c.id
         ORDER BY bucket_start DESC LIMIT 1
      ) s ON true
      LEFT JOIN LATERAL (
        SELECT bucket_start, stat_kind, state, sum FROM house_history_hourly
         WHERE capability_id = c.id AND origin = 'whombat'
         ORDER BY bucket_start DESC LIMIT 1
      ) h ON true`;
}

/**
 * The newest counter state and running sum of `row`'s two newest rows; the 5-minute row wins a tie. A row of another
 * kind (the sensor stopped counting) or without a state gives no baseline.
 */
export function newestCounterBaseline(row: CounterBaselineRow): { state: number; sum: number } | null {
  let best: { ms: number; state: number; sum: number } | null = null;
  const candidates = [
    [row.hourly_ms, row.hourly_kind, row.hourly_state, row.hourly_sum],
    [row.short_ms, row.short_kind, row.short_state, row.short_sum],
  ] as const;
  for (const [ms, kind, rawState, rawSum] of candidates) {
    if (ms === null || kind !== 'total' || rawState === null) continue;
    const state = Number(rawState);
    if (!Number.isFinite(state) || (best && Number(ms) < best.ms)) continue;
    const sum = rawSum === null ? 0 : Number(rawSum);
    best = { ms: Number(ms), state, sum: Number.isFinite(sum) ? sum : 0 };
  }
  return best && { state: best.state, sum: best.sum };
}
