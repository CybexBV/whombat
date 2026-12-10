/**
 * Setting up a Home box from Whombat, without a shell on it: what it reads (its sources), which Home Assistant entity
 * Compare checks each value against, the shadow week's checks, where Bring in reads Home Assistant, and the Home box's
 * backups and their recovery code.
 *
 * A source says only where a device is and how often Home reads it. Nothing here can make Home send anything to a
 * device: Home only listens to KNX, reads the Modbus devices one request at a time no faster than their floors, and reads
 * Shellys' status or listens for what they push.
 */
import { z } from 'zod';
import {
  BrandSlug,
  Bytes,
  Count,
  Day,
  DeviceId,
  HaEntityId,
  HomeBackupName,
  HueBridgeId,
  Maker,
  Name,
  Percent,
  SerialPath,
  ShellyGeneration,
  Timestamp,
  ValueId,
} from './common.js';

/* Sources --------------------------------------------------------------------------------------------------------- */

/** A device's address on the home network: a private IPv4 address only, never one on the internet. */
export const HomeNetworkAddress = z
  .ipv4()
  .refine(
    (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip),
    'a device on the home network (10.x, 172.16–31.x, 192.168.x or 169.254.x)',
  );

/** The least seconds between reads of each Modbus device: gentle on the device, whatever an owner asks. */
export const READ_EVERY_FLOOR = { victron: 5, charger: 10, menerga: 30 } as const;
const ReadEvery = (floor: number) => z.number().int().min(floor).max(3600);

const ModbusSource = (floor: number) =>
  z.strictObject({ on: z.boolean(), address: HomeNetworkAddress.nullable(), every: ReadEvery(floor) });

const VictronSource = z.strictObject({
  on: z.boolean(),
  address: HomeNetworkAddress.nullable(),
  every: ReadEvery(READ_EVERY_FLOOR.victron),
  /** From Home API 2.6: optional Modbus unit id for the VE.Bus inverter (defaults to 227; null skips VE.Bus). */
  vebusUnit: z.number().int().min(0).max(247).nullable().optional(),
});

/** Stable hardware id (MAC suffix or serial) for a discovered Shelly so DHCP IP changes keep its identity. */
export const ShellyHardwareId = z.string().regex(/^[A-Za-z0-9_:-]{1,64}$/);
export type ShellyHardwareId = z.infer<typeof ShellyHardwareId>;

/** At most this many Shellys Home reads. */
export const SHELLYS_MAX = 64;

/** Supported Zigbee USB coordinator adapter families (from Home API 2.8). */
export const ZIGBEE_ADAPTERS = ['ember', 'zstack', 'deconz'] as const;
export const ZigbeeAdapter = z.enum(ZIGBEE_ADAPTERS);
export type ZigbeeAdapter = z.infer<typeof ZigbeeAdapter>;

/** IEEE 802.15.4 2.4 GHz Zigbee channel (11–26). */
export const ZigbeeChannel = z.number().int().min(11).max(26);
export type ZigbeeChannel = z.infer<typeof ZigbeeChannel>;

/** At most this many Philips Hue bridges Home reads. */
export const HUE_BRIDGES_MAX = 8;

export const HueBridgeSetting = z.strictObject({
  bridgeId: HueBridgeId,
  address: HomeNetworkAddress,
  name: Name.optional(),
});
export type HueBridgeSetting = z.infer<typeof HueBridgeSetting>;

/** At most this many HomeWizard local devices Home reads. */
export const HOMEWIZARD_DEVICES_MAX = 32;

export const HomeWizardSerial = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);
export type HomeWizardSerial = z.infer<typeof HomeWizardSerial>;

export const HomeWizardDeviceSetting = z.strictObject({
  address: HomeNetworkAddress,
  serial: HomeWizardSerial.optional(),
});
export type HomeWizardDeviceSetting = z.infer<typeof HomeWizardDeviceSetting>;

/** P1 smart meter serial port: `'auto'` to detect a USB P1 cable, or an explicit serial device path. */
export const P1PortPath = z.union([z.literal('auto'), SerialPath]);
export type P1PortPath = z.infer<typeof P1PortPath>;

/**
 * What an owner sets for the sources: where each device is and how often Home reads it. Strict: a field this doesn't
 * name is refused, so nothing can slip in that would make Home send.
 */
export const SourceSettings = z.strictObject({
  /** Home listens to the bus through the KNX/IP interface, on a tunnel of its own. */
  knx: z.strictObject({ on: z.boolean(), interface: HomeNetworkAddress.nullable() }),
  victron: VictronSource,
  charger: ModbusSource(READ_EVERY_FLOOR.charger),
  menerga: ModbusSource(READ_EVERY_FLOOR.menerga),
  shelly: z.strictObject({
    on: z.boolean(),
    /** Mains-powered Shellys are read; sleeping ones are listened to when they push. */
    devices: z
      .array(
        z.strictObject({
          address: HomeNetworkAddress,
          generation: ShellyGeneration,
          sleeps: z.boolean(),
          name: Name.optional(),
          /** From Home API 2.6: hardware id so DHCP IP updates keep history and rooms intact. */
          id: ShellyHardwareId.optional(),
          /** From Home API 2.6: whether this Shelly uses local password auth (credentials stay off the API). */
          auth: z.boolean().optional(),
        }),
      )
      .max(SHELLYS_MAX),
  }),
  /** From Home API 2.8: Zigbee USB coordinator settings. Absent for askers below 2.8. */
  zigbee: z
    .strictObject({
      on: z.boolean(),
      portPath: SerialPath.nullable().optional(),
      adapter: ZigbeeAdapter.optional(),
      channel: ZigbeeChannel,
    })
    .optional(),
  /** From Home API 2.8: Philips Hue local bridges. Absent for askers below 2.8. */
  hue: z
    .strictObject({
      on: z.boolean(),
      bridges: z.array(HueBridgeSetting).max(HUE_BRIDGES_MAX),
    })
    .optional(),
  /** From Home API 2.8: on-box Matter controller. Absent for askers below 2.8. */
  matter: z.strictObject({ on: z.boolean() }).optional(),
  /** From Home API 2.8: HomeWizard local API devices. Absent for askers below 2.8. */
  homewizard: z
    .strictObject({
      devices: z.array(HomeWizardDeviceSetting).max(HOMEWIZARD_DEVICES_MAX),
    })
    .optional(),
  /** From Home API 2.8: direct USB P1 / DSMR smart meter cable. Absent for askers below 2.8. */
  p1: z
    .strictObject({
      on: z.boolean(),
      portPath: P1PortPath,
    })
    .optional(),
});
export type SourceSettings = z.infer<typeof SourceSettings>;

/** How a source stands now. */
export const SourceState = z.enum(['off', 'not_set', 'reading', 'unreachable', 'waiting']);

export const HomeSources = z.object({
  settings: SourceSettings,
  state: z
    .array(
      z.object({
        maker: Maker,
        /** From Home API 2.6: vendor brand slug for logo rendering; absent for askers below 2.6. */
        brand: BrandSlug.optional(),
        state: SourceState,
        devices: Count,
        /** When Home last read something from it. */
        lastAt: Timestamp.nullable(),
      }),
    )
    .max(16),
  /** The port sleeping Gen 2 and 3 Shellys push to, set on the Shelly itself (Home never changes a Shelly). */
  shellyPushPort: z.number().int().min(1).max(65_535),
});
export type HomeSources = z.infer<typeof HomeSources>;

/* Compare's mapping ----------------------------------------------------------------------------------------------- */

export const MappingCursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const MappingInput = z.object({
  maker: Maker.optional(),
  /** Only values that have no Home Assistant entity yet. */
  unmapped: z.boolean().optional(),
  after: MappingCursor.optional(),
  limit: z.number().int().min(1).max(200).default(100),
});

export const MappingRow = z.object({
  value: ValueId,
  device: DeviceId,
  name: Name,
  maker: Maker,
  entity: HaEntityId.nullable(),
  /** What Home thinks it is, from the names it brought in; the owner confirms it. */
  suggested: HaEntityId.nullable(),
  /** Bring in mapped it (KNX); an owner can still change it. */
  fromBringIn: z.boolean(),
});

export const Mapping = z.object({
  rows: z.array(MappingRow).max(200),
  total: Count,
  unmapped: Count,
  next: MappingCursor.nullable(),
});
export type Mapping = z.infer<typeof Mapping>;

export const MapInput = z.object({
  /** `entity: null` takes a value out of Compare. */
  map: z
    .array(z.object({ value: ValueId, entity: HaEntityId.nullable() }))
    .min(1)
    .max(200),
});

/* The shadow week ------------------------------------------------------------------------------------------------- */

/** What the shadow week needs: seven clean days in a row, no gap longer than ten minutes, enough of each day. */
export const SHADOW_WEEK = { days: 7, maxGapSeconds: 600, minCoverage: 95 } as const;

export const ShadowCheckName = z.enum(['core', 'drivers', 'store', 'home_assistant', 'makers', 'mapping']);

/** The check before the shadow week starts: whether everything Compare needs is in place. */
export const ShadowCheck = z.object({
  ready: z.boolean(),
  at: Timestamp,
  checks: z
    .array(
      z.object({
        check: ShadowCheckName,
        ok: z.boolean(),
        /** Makers without readings, or values without an entity; empty when it is fine. */
        missing: z.array(z.string().max(80)).max(16),
      }),
    )
    .max(8),
  makers: z
    .array(z.object({ maker: Maker, readings: Count, lastAt: Timestamp.nullable(), ok: z.boolean() }))
    .max(16),
});
export type ShadowCheck = z.infer<typeof ShadowCheck>;

export const ShadowDay = z.object({
  day: Day,
  state: z.enum(['clean', 'not_clean', 'short', 'gap', 'today']),
  coverage: Percent,
  /** The longest time, in seconds, with no reading or comparison. */
  longestGap: Count,
  toExplain: Count,
  makers: z.array(Maker).max(16),
  /**
   * From Home API 2.4, the day's match score: the share of the day's compared readings (`readings`) that matched Home
   * Assistant's, or differed where a person said Home is right, in percent with one decimal. Never 100 while a reading
   * differed unexplained. Absent on a day nothing was compared, and for an asker below 2.4.
   */
  matched: Percent.optional(),
  readings: Count.optional(),
});

/**
 * The shadow week as the final check sees it now. From 1.2 control doesn't wait for it: a week not passed when control
 * came is `superseded` (John, 7 December 2026), never failed, and an asker at 1.1 hears `not_started`.
 */
export const ShadowWeek = z.object({
  verdict: z.enum(['passed', 'running', 'not_started', 'superseded']),
  /** The seven clean days in a row once it passed. */
  passed: z.object({ from: Day, to: Day }).nullable(),
  cleanInARow: Count,
  days: z.array(ShadowDay).max(31),
  needs: z.object({
    days: Count,
    maxGapSeconds: Count,
    minCoverage: Percent,
    makers: z.array(Maker).max(16),
  }),
});
export type ShadowWeek = z.infer<typeof ShadowWeek>;

/* Bring in: where Whombat reads Home Assistant -------------------------------------------------------------------- */

/** An upload an owner made to Whombat for Bring in; Whombat's own id. */
export const ImportUploadId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
/** `owner/name` of a GitHub repository. */
export const GithubRepoName = z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/);

export const ImportFrom = z.discriminatedUnion('kind', [
  /** The Home Assistant connection this Whombat has: the default. */
  z.object({ kind: z.literal('home_assistant') }),
  z.object({
    kind: z.literal('github'),
    repo: GithubRepoName,
    /** A branch, tag or commit; the repository's default branch when left out. */
    ref: z
      .string()
      .regex(/^[A-Za-z0-9._/-]{1,200}$/)
      .optional(),
  }),
  z.object({ kind: z.literal('upload'), upload: ImportUploadId }),
]);
export type ImportFrom = z.infer<typeof ImportFrom>;

export const ImportPreviewInput = z.object({ from: ImportFrom.default({ kind: 'home_assistant' }) });

/* Backups --------------------------------------------------------------------------------------------------------- */

/**
 * The recovery code: the one way to open the Home box's backups on another Home box. It shows once on the Home box's
 * screen after pairing, until an owner says in Whombat it is written down (`recovery.written`). Neither Whombat nor
 * anyone else keeps it; an owner types it again only to restore a backup (`backup.restore`).
 */
export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRTVWXY2346789';
export const RecoveryCode = z
  .string()
  .regex(new RegExp(`^[${RECOVERY_CODE_ALPHABET}]{4}(?:-[${RECOVERY_CODE_ALPHABET}]{4}){6}$`));
export type RecoveryCode = z.infer<typeof RecoveryCode>;

export const RecoveryState = z.enum(['on_screen', 'written']);

/** The Home box's backups Whombat keeps, newest last; they stay after unpairing until an owner deletes them. */
export const HomeBackups = z.object({
  backups: z.array(z.object({ name: HomeBackupName, bytes: Bytes, at: Timestamp })).max(60),
  /** Whether this Whombat has a backup place to keep them at. */
  place: z.boolean(),
});
export type HomeBackups = z.infer<typeof HomeBackups>;

export const RestoreInput = z.object({ name: HomeBackupName, recoveryCode: RecoveryCode });
