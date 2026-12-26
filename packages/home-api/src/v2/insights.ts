/** Home API 2.63. A person's own session can read a report or plan, or send one utterance to Home. */
import { z } from 'zod';
import { base64Bytes, base64Data } from '../base64.js';
import { Count, Lang, Timestamp, Watts } from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

export const HOME_INSIGHTS_MINOR = 63;

const prose = (limit: number) => z.string().max(limit).regex(/\S/);
const moment = Timestamp.max(35);
const line = prose(320);

export const HomeDoctorInput = z.strictObject({ language: Lang });
export type HomeDoctorInput = z.infer<typeof HomeDoctorInput>;

export const HomeDoctorIncident = z.strictObject({
  id: prose(128),
  status: z.enum(['open', 'watching', 'recovered']),
  title: line,
  explanation: prose(1024),
  since: moment,
  lastSeen: moment,
  occurrences: Count.min(1),
  evidence: z.array(line).max(8),
  affected: z.array(prose(128)).max(16),
  steps: z.array(line).max(8),
  verification: prose(1024),
});
export type HomeDoctorIncident = z.infer<typeof HomeDoctorIncident>;

/** The owner sees the latest check. Stop before the first incident that won't fit and mark the report truncated. */
export const HomeDoctorReport = z
  .strictObject({
    checkedAt: moment.nullable(),
    stale: z.boolean(),
    truncated: z.boolean(),
    incidents: z.array(HomeDoctorIncident).max(24),
  })
  .refine(fitsHomePage);
export type HomeDoctorReport = z.infer<typeof HomeDoctorReport>;

// Only a room, a goal and its local deadline cross the sealed session. Never send a transcript.
export const HOME_WARMUP_MINOR = 66;
export const HomeWarmupInput = z.strictObject({
  language: Lang,
  room: prose(128).regex(/^[^\p{Cc}]+$/u),
  targetC: z.number().min(10).max(28),
  by: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});
export type HomeWarmupInput = z.infer<typeof HomeWarmupInput>;
export const HomeWarmup = z.strictObject({
  state: z.enum(['planned', 'unknown', 'ambiguous', 'unavailable']),
  message: line,
});
export type HomeWarmup = z.infer<typeof HomeWarmup>;

export const HomeEnergyPlanInput = z.strictObject({ language: Lang });
export type HomeEnergyPlanInput = z.infer<typeof HomeEnergyPlanInput>;

/** An intention, never a command or evidence that the equipment acted. Different devices may overlap. */
export const HomeEnergyPeriod = z
  .strictObject({
    start: moment,
    end: moment,
    kind: z.enum(['ev', 'battery', 'hot_water', 'heating', 'cooling']),
    action: z.enum(['charge', 'discharge', 'heat', 'cool', 'hold']),
    powerW: Watts.nullable(),
    reason: line,
  })
  .refine((period) => Date.parse(period.end) > Date.parse(period.start), 'end must follow start');
export type HomeEnergyPeriod = z.infer<typeof HomeEnergyPeriod>;

// The revision binds the owner's choice to one setup and every earlier scheduling change.
export const EnergyPlanDispatch = z.strictObject({
  enabled: z.boolean(),
  revision: z.string().regex(/^[A-Za-z0-9._-]{1,96}$/),
});
export type EnergyPlanDispatch = z.infer<typeof EnergyPlanDispatch>;

// A price or net cost may be negative. A missing estimate stays unknown.
const cost = z.number().min(-1_000_000).max(1_000_000).nullable();
export const HomeEnergyPlan = z
  .strictObject({
    asOf: moment,
    dispatch: EnergyPlanDispatch.optional(),
    until: moment.nullable(),
    state: z.enum(['ready', 'limited', 'unavailable']),
    baselineEur: cost,
    plannedEur: cost,
    reasons: z.array(line).max(16),
    periods: z.array(HomeEnergyPeriod).max(96),
  })
  .refine(fitsHomePage);
export type HomeEnergyPlan = z.infer<typeof HomeEnergyPlan>;

/** Raw mono PCM, 16 kHz, signed 16-bit little-endian samples. Each chunk has its own base64 padding. */
export const HOME_VOICE_CHUNK_BYTES = 32_768;
export const HOME_VOICE_MAX_SECONDS = 15;
export const HOME_VOICE_MAX_BYTES = HOME_VOICE_MAX_SECONDS * 16_000 * 2;
export const HOME_VOICE_MAX_CHUNKS = Math.ceil(HOME_VOICE_MAX_BYTES / HOME_VOICE_CHUNK_BYTES);

export function voiceListenRouteAllowed(route: HomeRoute): boolean {
  return route === 'home_network';
}

/** Home makes a fresh id from 16 random bytes for this app session alone. */
export const HomeVoiceListenId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export type HomeVoiceListenId = z.infer<typeof HomeVoiceListenId>;

/**
 * Send once, in order, within the same local app session. Home also checks the cumulative length against
 * HOME_VOICE_MAX_BYTES. Forget the audio and transcript on exit. Never log either or retry an upload.
 */
export const HomeVoiceListenInput = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status') }),
  z.strictObject({ op: z.literal('begin'), language: Lang }),
  z.strictObject({
    op: z.literal('chunk'),
    id: HomeVoiceListenId,
    index: z.int().min(0).lt(HOME_VOICE_MAX_CHUNKS),
    data: base64Data(HOME_VOICE_CHUNK_BYTES, 2).refine(
      (value) => base64Bytes(value) % 2 === 0,
      'whole samples',
    ),
  }),
  z.strictObject({ op: z.enum(['finish', 'cancel', 'poll']), id: HomeVoiceListenId }),
]);
export type HomeVoiceListenInput = z.infer<typeof HomeVoiceListenInput>;

/** Poll while working. Only the app gets the words and asks for review before any separate control call. */
export const HomeVoiceListenResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.enum(['ready', 'unavailable', 'busy', 'expired', 'cancelled', 'invalid', 'failed']),
  }),
  z.strictObject({
    state: z.literal('recording'),
    id: HomeVoiceListenId,
    next: z.int().min(0).max(HOME_VOICE_MAX_CHUNKS),
  }),
  z.strictObject({ state: z.literal('working'), id: HomeVoiceListenId }),
  z.strictObject({ state: z.literal('heard'), text: prose(512) }),
]);
export type HomeVoiceListenResult = z.infer<typeof HomeVoiceListenResult>;

export const INSIGHTS_CALL_SPECS = {
  'health.doctor': { ...read(HomeDoctorInput, HomeDoctorReport), need: 'owner', since: HOME_INSIGHTS_MINOR },
  'energy.warmup': { ...read(HomeWarmupInput, HomeWarmup), since: HOME_WARMUP_MINOR },
  'energy.plan': { ...read(HomeEnergyPlanInput, HomeEnergyPlan), since: HOME_INSIGHTS_MINOR },
  'energy.plan.use': {
    ...read(EnergyPlanDispatch, EnergyPlanDispatch),
    need: 'owner',
    changes: 'home_records',
    since: HOME_INSIGHTS_MINOR,
  },
  'voice.listen': {
    ...read(HomeVoiceListenInput, HomeVoiceListenResult),
    changes: 'app_session',
    since: HOME_INSIGHTS_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
