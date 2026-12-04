// Shared types and Zod config schema for the native Zigbee integration (`zigbee`).
import type { Definition } from 'zigbee-herdsman-converters';
import { z } from 'zod';

export const ZIGBEE_ADAPTERS = ['ember', 'zstack', 'deconz'] as const;
export const ZigbeeAdapterKind = z.enum(ZIGBEE_ADAPTERS);
export type ZigbeeAdapterKind = z.infer<typeof ZigbeeAdapterKind>;

/** Default duration (seconds) when opening Zigbee network joining. Strictly <= 254 (never 255/forever). */
export const ZIGBEE_PERMIT_JOIN_DEFAULT_SECONDS = 180;
export const ZIGBEE_PERMIT_JOIN_MAX_SECONDS = 254;

/** Maximum time allowed for a single door, lock, or gate command (never queued or retried past this). */
export const ZIGBEE_DOOR_COMMAND_TIMEOUT_MS = 10_000;

/** Default Zigbee channel for newly formed networks: sits clear of 2.4 GHz Wi-Fi channels 1, 6 and 11. */
export const ZIGBEE_DEFAULT_CHANNEL = 25;

/** Maximum size accepted for an uploaded Zigbee2MQTT `database.db` file. */
export const ZIGBEE_DATABASE_MAX_BYTES = 8 * 1024 * 1024;

/** Normalized Open Coordinator Backup (zigpy/open-coordinator-backup v1) stored inside sealed config. */
export const openCoordinatorBackupDeviceSchema = z.object({
  nwk_address: z
    .string()
    .regex(/^[0-9a-f]{1,4}$/)
    .nullable(),
  ieee_address: z.string().regex(/^[0-9a-f]{16}$/),
  is_child: z.boolean(),
  link_key: z
    .object({
      key: z.string().regex(/^[0-9a-f]{32}$/),
      rx_counter: z.number().int().min(0),
      tx_counter: z.number().int().min(0),
    })
    .optional(),
});

export const openCoordinatorBackupSchema = z.object({
  metadata: z.object({
    format: z.literal('zigpy/open-coordinator-backup'),
    version: z.literal(1),
    source: z.string().min(1).max(200),
    internal: z
      .object({
        date: z.string().min(1).max(64),
        znpVersion: z.number().int().optional(),
        ezspVersion: z.number().int().optional(),
      })
      .catchall(z.unknown()),
  }),
  stack_specific: z
    .object({
      zstack: z
        .object({
          tclk_seed: z
            .string()
            .regex(/^[0-9a-f]{32}$/)
            .optional(),
        })
        .optional(),
      ezsp: z
        .object({
          hashed_tclk: z
            .string()
            .regex(/^[0-9a-f]{32}$/)
            .optional(),
        })
        .optional(),
    })
    .optional(),
  coordinator_ieee: z.string().regex(/^[0-9a-f]{16}$/),
  pan_id: z.string().regex(/^[0-9a-f]{4}$/),
  extended_pan_id: z.string().regex(/^[0-9a-f]{16}$/),
  security_level: z.number().int().min(0).max(7),
  nwk_update_id: z.number().int().min(0).max(255),
  channel: z.number().int().min(11).max(26),
  channel_mask: z.array(z.number().int().min(11).max(26)).min(1),
  network_key: z.object({
    key: z.string().regex(/^[0-9a-f]{32}$/),
    sequence_number: z.number().int().min(0).max(255),
    frame_counter: z.number().int().min(0),
  }),
  devices: z.array(openCoordinatorBackupDeviceSchema),
});
export type OpenCoordinatorBackup = z.infer<typeof openCoordinatorBackupSchema>;

export const zigbeeTransportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('serial'),
    path: z.string().min(1).max(255),
    baudRate: z.number().int().min(9600).max(2_000_000),
    flowControl: z.boolean(),
    usbKey: z.string().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal('tcp'),
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    mdnsKey: z.string().min(1).max(200).optional(),
    /** The coordinator's mDNS host name and service type, learned when it answered mDNS; its address follows them. */
    mdnsHost: z.string().min(1).max(255).optional(),
    mdnsService: z.string().min(1).max(100).optional(),
  }),
]);
export type ZigbeeTransportConfig = z.infer<typeof zigbeeTransportSchema>;

export const zigbeeNetworkConfigSchema = z.object({
  panId: z.number().int().min(1).max(0xfffe),
  extendedPanId: z.string().regex(/^[0-9a-f]{16}$/),
  channel: z.number().int().min(11).max(26),
  /** 16-byte network key as 32 lowercase hex characters (stored sealed with the instance config). */
  networkKey: z.string().regex(/^[0-9a-f]{32}$/),
});
export type ZigbeeNetworkConfig = z.infer<typeof zigbeeNetworkConfigSchema>;

/** Sealed instance configuration persisted by the house service host. */
export const zigbeeConfigSchema = z.object({
  adapter: ZigbeeAdapterKind,
  transport: zigbeeTransportSchema,
  network: zigbeeNetworkConfigSchema,
  /** Present when the network was imported from a ZHA or Zigbee2MQTT coordinator backup. */
  coordinatorBackup: openCoordinatorBackupSchema.optional(),
  /** Optional Zigbee2MQTT `database.db` JSONL imported alongside a backup so device interviews carry over immediately. */
  importedDatabase: z.string().max(ZIGBEE_DATABASE_MAX_BYTES).optional(),
  /**
   * Set by setup when the person agreed to replace the network the stick holds: the first start may form over it.
   * Dropped once that start succeeded; from then on a stick holding another network is never started.
   */
  replaceStickNetwork: z.literal(true).optional(),
  /** Known coordinator IEEE address (`0x...`), populated from backup or first start. */
  coordinatorIeee: z
    .string()
    .regex(/^0x[0-9a-f]{16}$/)
    .optional(),
});
export type ZigbeeConfig = z.infer<typeof zigbeeConfigSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Runtime controller facade (structurally compatible with zigbee-herdsman's Controller and testable via doubles)
// ---------------------------------------------------------------------------------------------------------------

export interface ZigbeeEndpointLike {
  ID: number;
  deviceIeeeAddress?: string;
  readonly inputClusters?: readonly number[];
  read?(
    cluster: string | number,
    attributes: (string | number)[],
    options?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  write?(
    cluster: string | number,
    attributes: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<void>;
  command?(
    cluster: string | number,
    command: string | number,
    payload: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
  commandResponse?(
    cluster: string | number,
    command: string | number,
    payload: Record<string, unknown>,
    options?: Record<string, unknown>,
    transactionSequenceNumber?: number,
  ): Promise<unknown>;
  bind?(cluster: string | number, target: unknown): Promise<void>;
  configureReporting?(
    cluster: string | number,
    items: unknown[],
    options?: Record<string, unknown>,
  ): Promise<void>;
}

export interface ZigbeeDeviceLike {
  readonly ieeeAddr: string;
  readonly type: 'Coordinator' | 'Router' | 'EndDevice' | 'Unknown' | 'GreenPower';
  readonly networkAddress: number;
  readonly manufacturerName?: string;
  readonly modelID?: string;
  readonly powerSource?: string;
  readonly interviewState?: string;
  readonly lastSeen?: number;
  /** Non-zero for a device herdsman keeps requests for until it wakes (it knows the device's check-in). */
  readonly pendingRequestTimeout?: number;
  readonly endpoints: ZigbeeEndpointLike[];
  meta: Record<string, unknown>;
  getEndpoint(id: number): ZigbeeEndpointLike | undefined;
  interview?(ignoreCache?: boolean): Promise<void>;
  removeFromNetwork?(clearCache?: boolean): Promise<void>;
  removeFromDatabase?(clearCache?: boolean): void;
  save?(writeDatabase?: boolean): void;
}

export interface ZigbeeMessageEvent {
  type: string;
  device: ZigbeeDeviceLike;
  endpoint: ZigbeeEndpointLike;
  cluster: string | number;
  data: Record<string, unknown> | Array<string | number> | Buffer;
  linkquality: number;
  groupID: number;
  meta: {
    zclTransactionSequenceNumber?: number;
    manufacturerCode?: number;
    frameControl?: unknown;
    rawData: Buffer;
  };
}

export interface ZigbeeControllerOptions {
  network: {
    panID: number;
    extendedPanID: number[];
    channelList: number[];
    networkKey: number[];
    networkKeyDistribute: boolean;
  };
  transport: {
    path: string;
    adapter: ZigbeeAdapterKind;
  };
  databasePath: string;
  databaseBackupPath: string;
  backupPath: string;
  adapter: {
    disableLED: boolean;
  };
  acceptJoiningDeviceHandler: (ieeeAddr: string) => Promise<boolean>;
}

export interface ZigbeeController {
  start(abortSignal?: AbortSignal): Promise<'resumed' | 'reset' | 'restored'>;
  stop(): Promise<void>;
  permitJoin(time: number): Promise<void>;
  getPermitJoin(): boolean;
  getNetworkParameters(): Promise<{
    panID: number;
    extendedPanID: string;
    channel: number;
    nwkUpdateID: number;
  }>;
  getCoordinatorVersion(): Promise<{ type: string; meta: Record<string, number | string> }>;
  getDevices(): ZigbeeDeviceLike[];
  getDeviceByIeeeAddr(ieeeAddr: string): ZigbeeDeviceLike | undefined;
  on(event: 'message', listener: (data: ZigbeeMessageEvent) => void): unknown;
  on(event: 'deviceJoined', listener: (data: { device: ZigbeeDeviceLike }) => void): unknown;
  on(event: 'deviceAnnounce', listener: (data: { device: ZigbeeDeviceLike }) => void): unknown;
  on(event: 'deviceNetworkAddressChanged', listener: (data: { device: ZigbeeDeviceLike }) => void): unknown;
  on(
    event: 'deviceInterview',
    listener: (data: { status: 'started' | 'successful' | 'failed'; device: ZigbeeDeviceLike }) => void,
  ): unknown;
  on(event: 'deviceLeave', listener: (data: { ieeeAddr: string }) => void): unknown;
  on(event: 'permitJoinChanged', listener: (data: { permitted: boolean; time?: number }) => void): unknown;
  on(event: 'adapterDisconnected', listener: () => void): unknown;
  removeAllListeners?(): unknown;
}

export type ZigbeeExistingNetworkStatus = 'present' | 'none' | 'unknown';

/** The network a stick holds, as Whombat stores it (extended PAN ID big-endian, like zigpy's backups). */
export interface ZigbeeStickNetwork {
  panId: number;
  extendedPanId: string;
}

export interface ZigbeeProbeResult {
  reachable: true;
  detectedAdapter?: ZigbeeAdapterKind;
  existingNetwork: ZigbeeExistingNetworkStatus;
  /** Which network, when the stick holds one and told us its ids. */
  network?: ZigbeeStickNetwork;
  /** Ember only: the EZSP protocol version the stick's firmware speaks. */
  ezspVersion?: number;
}

export interface ZigbeeRuntimeDeps {
  createController?: (options: ZigbeeControllerOptions) => ZigbeeController;
  findDefinition?: (device: ZigbeeDeviceLike) => Promise<Definition | undefined>;
  probeTcp?: (
    host: string,
    port: number,
    options: { adapter: ZigbeeAdapterKind; timeoutMs: number; signal?: AbortSignal },
  ) => Promise<ZigbeeProbeResult>;
}
