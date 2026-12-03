// Single-controller-per-box Matter backend built on `@matter/main` (matter.js 0.18+ `ServerNode` +
// `ControllerBehavior` + `ClientNode` API) with no BLE or native addons, no process takeover, and zero disk writes.
import './bootstrap.js';
import {
  AddressUnreachableError,
  ChangeNotificationService,
  type ClientNode,
  ControllerBehavior,
  DeviceNotDiscoveredError,
  type Endpoint,
  NetworkUnreachableError,
  NoAddressAvailableError,
  NodeConnectionState,
  NoResponseTimeoutError,
  Seconds,
  ServerNode,
  TimeoutError,
} from '@matter/main';
import {
  FabricAuthority,
  PairRetransmissionLimitReachedError,
  PeerLeftError,
  PeerUnreachableError,
  PeerUnresponsiveError,
  RetransmissionLimitReachedError,
} from '@matter/main/protocol';
import { Status, StatusResponseError, VendorId } from '@matter/main/types';
import { z } from 'zod';
import type { InstanceStore, IntegrationContext } from '../integration.js';
import type {
  MatterClusterSnapshot,
  MatterEndpointSnapshot,
  MatterNodeSnapshot,
  MatterOperation,
} from './clusters.js';
import { attachMatterLogger } from './logging.js';
import { type ParsedPairingCode, stripIpv6Decorations, walkErrorChain } from './pairing.js';
import {
  createMatterEnvironment,
  estimateSnapshotBytes,
  MATTER_STORE_COALESCE_MS,
  MAX_FABRIC_STORAGE_BYTES,
  type MatterStorageSnapshot,
  MatterStorageSnapshotSchema,
  WhombatMatterStorageDriver,
} from './storage.js';

export const MATTER_CONFIG_VERSION = 1;
export const DEFAULT_FABRIC_LABEL = 'Whombat';
/** Fixed UDP port bound by the Matter controller for CASE sessions and inbound subscription reports. */
export const MATTER_CONTROLLER_PORT = 5541;
/** Standard mDNS UDP port used by matter.js for operational (`_matter._tcp`) and commissionable discovery. */
export const MATTER_MDNS_PORT = 5353;
const DEFAULT_COMMISSION_TIMEOUT_SECONDS = 90;
const SYSTEM_BEHAVIORS = new Set(['parts', 'index', 'commissioning', 'network', 'icd']);

/** Metadata recorded per commissioned Matter peer inside the box's single Matter controller config. */
export const MatterPeerRecordSchema = z.object({
  nodeId: z.string().min(1).max(64),
  uniqueKey: z.string().min(1).max(200),
  deviceName: z.string().min(1).max(120),
  vendorName: z.string().max(120).nullable(),
  productName: z.string().max(120).nullable(),
  serialNumber: z.string().max(120).nullable(),
  uniqueId: z.string().max(120).nullable(),
  vendorId: z.number().int().min(0).max(65535).nullable().optional(),
  productId: z.number().int().min(0).max(65535).nullable().optional(),
  /** Commissionable discovery key seen during setup, used to reject duplicate pairings before PASE. */
  foundKey: z.string().max(200).nullable().optional(),
  /** Known peer IP addresses seen at commissioning, used for pre-pairing duplicate detection. */
  addresses: z.array(z.string().max(128)).max(16).optional(),
});
export type MatterPeerRecord = z.infer<typeof MatterPeerRecordSchema>;

/**
 * Sealed configuration for the box's single Matter controller instance (`single: true`).
 *
 * `fabricStorage` holds ONLY the sealed fabric, CA, sequential node-id counter, and peer-address contexts
 * (never remote cluster attribute caches) and is capped at `MAX_FABRIC_STORAGE_BYTES`.
 */
export const MatterConfigSchema = z
  .object({
    controllerId: z.string().min(1).max(120),
    adminFabricLabel: z.string().min(1).max(32).default(DEFAULT_FABRIC_LABEL),
    /** Fixed UDP port bound by the Matter controller (defaults to `MATTER_CONTROLLER_PORT`, 5541). */
    controllerPort: z.number().int().min(1024).max(65535).default(MATTER_CONTROLLER_PORT),
    fabricId: z.string().min(1).max(64),
    adminNodeId: z.string().min(1).max(64),
    peers: z.array(MatterPeerRecordSchema).max(256),
    /** Sealed matter.js KV snapshot containing ONLY fabric, CA, controller, and peer-address contexts. */
    fabricStorage: MatterStorageSnapshotSchema,
  })
  .refine((cfg) => estimateSnapshotBytes(cfg.fabricStorage) <= MAX_FABRIC_STORAGE_BYTES, {
    message: `Matter fabricStorage exceeds ${MAX_FABRIC_STORAGE_BYTES} bytes.`,
  });
export type MatterConfig = z.infer<typeof MatterConfigSchema>;

/** Thrown when the loaded fabric ID does not match the sealed `config.fabricId`. */
export class MatterFabricMismatchError extends Error {
  readonly expectedFabricId: string;
  readonly loadedFabricIds: string[];

  constructor(expectedFabricId: string, loadedFabricIds: string[]) {
    super(
      `Matter fabric ID mismatch: expected ${expectedFabricId}, loaded [${loadedFabricIds.join(', ') || 'none'}].`,
    );
    this.name = 'MatterFabricMismatchError';
    this.expectedFabricId = expectedFabricId;
    this.loadedFabricIds = loadedFabricIds;
  }
}

export interface MatterPeerCommissionInput {
  pairing: ParsedPairingCode;
  /** ONLY set when the user explicitly typed a host address (never copied from mDNS `found.host`). */
  directHost: string | null;
  directPort: number | null;
  foundKey: string | null;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface MatterInitialCommissionInput extends MatterPeerCommissionInput {
  controllerId: string;
  adminFabricLabel: string;
}

export interface MatterPeerCommissionOutcome {
  peer: MatterPeerRecord;
  snapshot: MatterNodeSnapshot;
  fabricStorage: MatterStorageSnapshot;
}

export interface MatterInitialCommissionOutcome {
  config: MatterConfig;
  peer: MatterPeerRecord;
  snapshot: MatterNodeSnapshot;
}

export interface MatterRuntimeCallbacks {
  onNodeSnapshot(snapshot: MatterNodeSnapshot): void;
  onConnectionChange(nodeId: string, connected: boolean): void;
  onClusterEvent(event: {
    nodeId: string;
    endpointNumber: number;
    cluster: string;
    eventName: string;
    payload: Record<string, unknown> | undefined;
    timestampMs: number;
  }): void;
  /** Fired when sealed fabric or peer-address storage changes during runtime (e.g. NOC rotation). */
  onFabricStorageChange?(fabricStorage: MatterStorageSnapshot): void;
}

export interface MatterRuntimeSession {
  /** Operational fabric ID loaded by this controller; must equal `config.fabricId`. */
  readonly fabricId: string | null;
  /** Current snapshots for all commissioned peers on this controller. */
  snapshots(): MatterNodeSnapshot[];
  /** Known operational IP addresses for a commissioned peer, used for pre-pairing duplicate checks. */
  peerAddresses?(nodeId: string): string[];
  /** Commissions an additional peer onto this running controller's existing fabric. */
  commissionPeer(
    ctx: IntegrationContext,
    input: MatterPeerCommissionInput,
  ): Promise<MatterPeerCommissionOutcome>;
  /** Removes Whombat's fabric from one peer (`RemoveFabric`) before forgetting it locally. */
  decommissionPeer(ctx: IntegrationContext, nodeId: string): Promise<MatterStorageSnapshot>;
  /** Executes a Matter cluster command or attribute write against a commissioned peer. */
  execute(nodeId: string, operation: MatterOperation): Promise<void>;
  /** Requests resubscription/reconnect for a peer whose subscription dropped. */
  reconnect(nodeId: string): Promise<void>;
  /** Exports the current sealed fabric & peer-address storage snapshot. */
  exportFabricStorage(): MatterStorageSnapshot;
  /** Closes all sessions, subscriptions, sockets, and flushes coalesced cache writes cleanly. */
  close(): Promise<void>;
}

/**
 * Controller backend boundary. Production runs `matterJsBackend` against `@matter/main`; tests inject a
 * recorded-reply fake backend so no real network sockets or devices are ever touched.
 */
export interface MatterControllerBackend {
  /** Creates the box's single Matter fabric and commissions the first device onto it. */
  commissionInitial(
    ctx: IntegrationContext,
    input: MatterInitialCommissionInput,
  ): Promise<MatterInitialCommissionOutcome>;
  /** Starts the box's single Matter controller from sealed config. */
  start(
    ctx: IntegrationContext,
    config: MatterConfig,
    callbacks: MatterRuntimeCallbacks,
  ): Promise<MatterRuntimeSession>;
  /** Tears down and unpairs every commissioned peer (`RemoveFabric`) when the instance is removed. */
  removeAll(ctx: IntegrationContext, config: MatterConfig): Promise<void>;
}

const ControllerRootEndpoint = ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior);

function snapshotEndpoint(ep: Endpoint): MatterEndpointSnapshot {
  const clusters: Record<string, MatterClusterSnapshot> = {};
  const supported = ep.behaviors.supported as Record<string, unknown>;
  for (const id of Object.keys(supported)) {
    if (SYSTEM_BEHAVIORS.has(id)) continue;
    const rawState = ep.maybeStateOf(id);
    if (!rawState || typeof rawState !== 'object') continue;
    const rawFeatures = ep.maybeFeaturesOf(id);
    const features: Record<string, boolean> = {};
    if (rawFeatures && typeof rawFeatures === 'object') {
      for (const [fk, fv] of Object.entries(rawFeatures)) {
        if (typeof fv === 'boolean') features[fk] = fv;
      }
    }
    clusters[id] = {
      id,
      features,
      attributes: { ...(rawState as Record<string, unknown>) },
    };
  }

  const descriptorState = clusters.descriptor?.attributes ?? {};
  const rawDeviceTypes = Array.isArray(descriptorState.deviceTypeList) ? descriptorState.deviceTypeList : [];
  const deviceTypes: number[] = [];
  for (const entry of rawDeviceTypes) {
    if (entry && typeof entry === 'object') {
      const dt = (entry as { deviceType?: unknown }).deviceType;
      if (typeof dt === 'number' && Number.isFinite(dt)) deviceTypes.push(dt);
    }
  }
  const rawParts = Array.isArray(descriptorState.partsList) ? descriptorState.partsList : [];
  const partsList = rawParts.filter((p): p is number => typeof p === 'number' && Number.isFinite(p));

  return {
    number: ep.number,
    deviceTypes,
    ...(partsList.length > 0 ? { partsList } : {}),
    clusters,
  };
}

function snapshotClientNode(peer: ClientNode): MatterNodeSnapshot {
  const peerNodeId = peer.peerAddress ? String(peer.peerAddress.nodeId) : String(peer.id);
  const endpoints: MatterEndpointSnapshot[] = [];
  for (const ep of peer.endpoints) {
    try {
      endpoints.push(snapshotEndpoint(ep));
    } catch {
      // Ignore an endpoint still mid-construction; `readable` will emit once ready.
    }
  }
  endpoints.sort((a, b) => a.number - b.number);
  return {
    nodeId: peerNodeId,
    connected: peer.lifecycle.connectionState === NodeConnectionState.Connected,
    endpoints,
  };
}

function extractPeerIps(peer: ClientNode): string[] {
  const raw = peer.maybeStateOf('commissioning')?.addresses;
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const entry of raw) {
    if (entry && typeof entry === 'object' && typeof (entry as { ip?: unknown }).ip === 'string') {
      const normalized = stripIpv6Decorations((entry as { ip: string }).ip);
      if (normalized) out.add(normalized);
    }
  }
  return [...out];
}

function findClientNodeForEndpoint(server: ServerNode, endpoint: Endpoint): ClientNode | null {
  let current: Endpoint | undefined = endpoint;
  while (current) {
    for (const peer of server.peers.commissioned) {
      if (peer === current) return peer;
    }
    current = current.owner;
  }
  return null;
}

function extractNodeMetadata(snapshot: MatterNodeSnapshot): {
  deviceName: string;
  vendorName: string | null;
  productName: string | null;
  serialNumber: string | null;
  uniqueId: string | null;
  vendorId: number | null;
  productId: number | null;
} {
  const root = snapshot.endpoints.find((e) => e.number === 0);
  const bi = root?.clusters.basicInformation?.attributes ?? {};
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  const vendorName = str(bi.vendorName);
  const productName = str(bi.productName) ?? str(bi.productLabel);
  const nodeLabel = str(bi.nodeLabel);
  const serialNumber = str(bi.serialNumber);
  const uniqueId = str(bi.uniqueId);
  const vendorId = num(bi.vendorId);
  const productId = num(bi.productId);
  const deviceName = (nodeLabel ?? productName ?? vendorName ?? `Matter ${snapshot.nodeId}`).slice(0, 120);

  return { deviceName, vendorName, productName, serialNumber, uniqueId, vendorId, productId };
}

/** Builds a stable unique key for a commissioned Matter node so duplicate setup is detected cleanly. */
export function buildNodeUniqueKey(meta: {
  vendorId: number | null;
  productId: number | null;
  uniqueId: string | null;
  serialNumber: string | null;
  fabricId: string | null;
  peerNodeId: string;
}): string {
  if (meta.uniqueId) {
    const vp = meta.vendorId !== null ? `${meta.vendorId}:${meta.productId ?? 0}:` : '';
    return `matter:${vp}uid:${meta.uniqueId}`;
  }
  if (meta.serialNumber) {
    const vp = meta.vendorId !== null ? `${meta.vendorId}:${meta.productId ?? 0}:` : '';
    return `matter:${vp}sn:${meta.serialNumber}`;
  }
  return `matter:fabric:${meta.fabricId ?? 'local'}:node:${meta.peerNodeId}`;
}

export async function createControllerServer(options: {
  controllerId: string;
  adminFabricLabel: string;
  port?: number;
  store?: InstanceStore | null;
  sealedSnapshot?: MatterStorageSnapshot | null;
  scheduleTimer?: (fn: () => void, ms: number) => { cancel(): void };
  coalesceMs?: number;
  onSealedChange?: () => void;
  parentEnvironment?: import('@matter/main').Environment;
  autoStartCommissionedPeers?: boolean;
}): Promise<{ server: ServerNode; driver: WhombatMatterStorageDriver }> {
  const driver = new WhombatMatterStorageDriver({
    store: options.store ?? null,
    sealedSnapshot: options.sealedSnapshot ?? null,
    scheduleTimer: options.scheduleTimer,
    coalesceMs: options.coalesceMs ?? MATTER_STORE_COALESCE_MS,
    onSealedChange: options.onSealedChange,
  });
  await driver.initialize();
  const env = createMatterEnvironment(`matter-${options.controllerId}`, driver, options.parentEnvironment);
  // Bind the declared fixed controller UDP port (never ephemeral) so inbound device subscription reports
  // pass the house service firewall.
  const port = options.port ?? MATTER_CONTROLLER_PORT;
  const server = await ServerNode.create(ControllerRootEndpoint, {
    id: options.controllerId,
    environment: env,
    controller: {
      adminFabricLabel: options.adminFabricLabel,
      ble: false,
      ip: true,
      nodeIdAssignment: 'sequential',
    },
    commissioning: {
      enabled: false,
    },
    network: {
      port,
      ble: false,
      autoStartCommissionedPeers: options.autoStartCommissionedPeers ?? true,
    },
  });
  return { server, driver };
}

async function commissionOnServer(
  server: ServerNode,
  input: MatterPeerCommissionInput,
  autoSubscribe: boolean,
): Promise<ClientNode> {
  const timeoutSec = Math.max(
    10,
    Math.round((input.timeoutMs || DEFAULT_COMMISSION_TIMEOUT_SECONDS * 1000) / 1000),
  );
  const timeout = Seconds(timeoutSec);

  // Only bypass mDNS discovery with `forDescriptor` when the person explicitly typed a host address.
  // For discovered devices, `peers.commission({ pairingCode })` lets matter.js discover and try every
  // advertised IPv4 and IPv6 address (critical for IPv6-only Matter devices).
  if (input.directHost) {
    const descriptorPeer = await server.peers.forDescriptor({
      addresses: [{ type: 'udp', ip: input.directHost, port: input.directPort ?? 5540 }],
      ...(input.pairing.discriminator !== undefined ? { D: input.pairing.discriminator } : {}),
      ...(input.pairing.vendorId !== undefined
        ? { VP: `${input.pairing.vendorId}+${input.pairing.productId ?? 0}` }
        : {}),
    });
    await descriptorPeer.commission({
      passcode: input.pairing.passcode,
      ...(input.pairing.discriminator !== undefined ? { discriminator: input.pairing.discriminator } : {}),
      ...(input.pairing.vendorId !== undefined ? { vendorId: VendorId(input.pairing.vendorId) } : {}),
      ...(input.pairing.productId !== undefined ? { productId: input.pairing.productId } : {}),
      timeout,
      abort: input.signal,
      autoSubscribe,
      autoStateInitialize: true,
    });
    return descriptorPeer;
  }

  return await server.peers.commission({
    pairingCode: input.pairing.raw,
    timeout,
    abort: input.signal,
    autoSubscribe,
    autoStateInitialize: true,
  });
}

function buildPeerRecord(
  peer: ClientNode,
  snapshot: MatterNodeSnapshot,
  fabricId: string | null,
  foundKey: string | null,
): MatterPeerRecord {
  const meta = extractNodeMetadata(snapshot);
  const uniqueKey = buildNodeUniqueKey({
    vendorId: meta.vendorId,
    productId: meta.productId,
    uniqueId: meta.uniqueId,
    serialNumber: meta.serialNumber,
    fabricId,
    peerNodeId: snapshot.nodeId,
  });
  const addresses = extractPeerIps(peer);
  return {
    nodeId: snapshot.nodeId,
    uniqueKey,
    deviceName: meta.deviceName,
    vendorName: meta.vendorName,
    productName: meta.productName,
    serialNumber: meta.serialNumber,
    uniqueId: meta.uniqueId,
    ...(meta.vendorId !== null ? { vendorId: meta.vendorId } : {}),
    ...(meta.productId !== null ? { productId: meta.productId } : {}),
    ...(foundKey ? { foundKey } : {}),
    ...(addresses.length > 0 ? { addresses } : {}),
  };
}

function isUnreachableForDecommission(error: unknown): boolean {
  for (const item of walkErrorChain(error)) {
    if (
      item instanceof PeerUnreachableError ||
      item instanceof PeerLeftError ||
      item instanceof PeerUnresponsiveError ||
      item instanceof RetransmissionLimitReachedError ||
      item instanceof PairRetransmissionLimitReachedError ||
      item instanceof DeviceNotDiscoveredError ||
      item instanceof NetworkUnreachableError ||
      item instanceof AddressUnreachableError ||
      item instanceof NoAddressAvailableError ||
      item instanceof NoResponseTimeoutError ||
      item instanceof TimeoutError
    ) {
      return true;
    }
  }
  return false;
}

async function decommissionOrDeletePeer(ctx: IntegrationContext, peer: ClientNode): Promise<void> {
  const nodeId = peer.peerAddress ? String(peer.peerAddress.nodeId) : String(peer.id);
  try {
    // Sends OperationalCredentials.RemoveFabric to the device, then removes it locally.
    await peer.decommission();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    ctx.log.warn(
      isUnreachableForDecommission(err)
        ? 'Matter peer unreachable during RemoveFabric; removing locally'
        : 'Matter RemoveFabric failed; removing peer locally',
      { nodeId, error: reason },
    );
    await peer.delete().catch((deleteErr) => {
      ctx.log.warn('Failed to delete Matter peer locally after decommission failure', {
        nodeId,
        error: deleteErr instanceof Error ? deleteErr.message : String(deleteErr),
      });
    });
  }
}

/**
 * Verifies that `FabricAuthority` loaded the exact fabric ID recorded in the sealed config.
 * Never calls `defaultFabric()` when missing so matter.js can never silently create a new fabric.
 */
export async function verifyLoadedFabricId(server: ServerNode, expectedFabricId: string): Promise<string> {
  const authority = await server.env.load(FabricAuthority);
  const loadedIds = authority.fabrics.map((f) => String(f.fabricId));
  const matching = authority.fabrics.find((f) => String(f.fabricId) === expectedFabricId);
  if (!matching) {
    throw new MatterFabricMismatchError(expectedFabricId, loadedIds);
  }
  return String(matching.fabricId);
}

/** Live `@matter/main` controller backend (one controller per box on UDP 5541). */
export const matterJsBackend: MatterControllerBackend = {
  async commissionInitial(ctx, input): Promise<MatterInitialCommissionOutcome> {
    const detachLog = attachMatterLogger(ctx.log);
    const { server, driver } = await createControllerServer({
      controllerId: input.controllerId,
      adminFabricLabel: input.adminFabricLabel,
      scheduleTimer: (fn, ms) => ctx.setTimeout(fn, ms),
    });

    try {
      await server.start();
      const peer = await commissionOnServer(server, input, false);
      const snapshot = snapshotClientNode(peer);
      const authority = await server.env.load(FabricAuthority);
      const fabric = authority.fabrics[0];
      if (!fabric) {
        throw new Error('Matter controller failed to initialize a fabric during commissioning.');
      }
      const fabricId = String(fabric.fabricId);
      const adminNodeId = String(fabric.nodeId);
      const peerRecord = buildPeerRecord(peer, snapshot, fabricId, input.foundKey);

      await server.close();
      const fabricStorage = driver.exportFabricSnapshot();

      const config: MatterConfig = {
        controllerId: input.controllerId,
        adminFabricLabel: input.adminFabricLabel,
        controllerPort: MATTER_CONTROLLER_PORT,
        fabricId,
        adminNodeId,
        peers: [peerRecord],
        fabricStorage,
      };

      ctx.log.info('Matter controller fabric initialized and first peer commissioned', {
        controllerId: input.controllerId,
        fabricId,
        peerNodeId: peerRecord.nodeId,
        deviceName: peerRecord.deviceName,
      });

      return { config, peer: peerRecord, snapshot };
    } catch (err) {
      await server.close().catch(() => {});
      throw err;
    } finally {
      detachLog();
    }
  },

  async start(ctx, config, callbacks): Promise<MatterRuntimeSession> {
    const detachLog = attachMatterLogger(ctx.log);
    let ready = false;
    let driverRef: WhombatMatterStorageDriver | null = null;

    const { server, driver } = await createControllerServer({
      controllerId: config.controllerId,
      adminFabricLabel: config.adminFabricLabel,
      port: config.controllerPort ?? MATTER_CONTROLLER_PORT,
      store: ctx.store ?? null,
      sealedSnapshot: config.fabricStorage,
      scheduleTimer: (fn, ms) => ctx.setTimeout(fn, ms),
      onSealedChange: () => {
        if (!ready || !driverRef || !callbacks.onFabricStorageChange) return;
        try {
          callbacks.onFabricStorageChange(driverRef.exportFabricSnapshot());
        } catch (err) {
          ctx.log.warn('Failed to export updated Matter fabric storage snapshot', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    });
    driverRef = driver;

    let loadedFabricId: string;
    try {
      loadedFabricId = await verifyLoadedFabricId(server, config.fabricId);
    } catch (err) {
      await server.close().catch(() => {});
      detachLog();
      throw err;
    }

    const cleanups: (() => void)[] = [];
    const observedPeers = new WeakSet<ClientNode>();

    const attachPeer = (peer: ClientNode): void => {
      if (observedPeers.has(peer)) return;
      observedPeers.add(peer);
      const resolveNodeId = (): string =>
        peer.peerAddress ? String(peer.peerAddress.nodeId) : String(peer.id);

      const onConn = (state: NodeConnectionState) => {
        const nodeId = resolveNodeId();
        const connected = state === NodeConnectionState.Connected;
        callbacks.onConnectionChange(nodeId, connected);
        if (connected) {
          callbacks.onNodeSnapshot(snapshotClientNode(peer));
        }
      };
      peer.lifecycle.connectionStateChanged.on(onConn);
      cleanups.push(() => peer.lifecycle.connectionStateChanged.off(onConn));

      const onSeeded = () => {
        callbacks.onNodeSnapshot(snapshotClientNode(peer));
      };
      peer.lifecycle.seeded.on(onSeeded);
      cleanups.push(() => peer.lifecycle.seeded.off(onSeeded));
    };

    const notifications = server.env.get(ChangeNotificationService);
    const onChange = (change: ChangeNotificationService.Change) => {
      const peer = findClientNodeForEndpoint(server, change.endpoint);
      if (!peer) return;
      const nodeId = peer.peerAddress ? String(peer.peerAddress.nodeId) : String(peer.id);
      if (change.kind === 'event') {
        callbacks.onClusterEvent({
          nodeId,
          endpointNumber: change.endpoint.number,
          cluster: change.behavior.id,
          eventName: change.event.name[0]
            ? change.event.name[0].toLowerCase() + change.event.name.slice(1)
            : change.event.name,
          payload: change.payload ? { ...(change.payload as Record<string, unknown>) } : undefined,
          timestampMs: change.resolvedTimestamp ?? ctx.now(),
        });
        return;
      }
      callbacks.onNodeSnapshot(snapshotClientNode(peer));
    };
    notifications.change.on(onChange);
    cleanups.push(() => notifications.change.off(onChange));

    const onPeerAdded = (peer: ClientNode) => {
      attachPeer(peer);
      if (peer.lifecycle.isCommissioned) {
        callbacks.onNodeSnapshot(snapshotClientNode(peer));
      }
    };
    server.peers.added.on(onPeerAdded);
    cleanups.push(() => server.peers.added.off(onPeerAdded));

    for (const peer of server.peers.commissioned) {
      attachPeer(peer);
    }

    try {
      await server.start();
    } catch (err) {
      for (const fn of cleanups) fn();
      await server.close().catch(() => {});
      detachLog();
      throw err;
    }

    // Ensure every commissioned peer has autoSubscribe enabled (SustainedSubscription resubscribes on loss).
    for (const peer of server.peers.commissioned) {
      attachPeer(peer);
      try {
        await peer.setStateOf('network', { autoSubscribe: true, isDisabled: false });
      } catch (err) {
        ctx.log.warn('Failed to enable autoSubscribe for Matter peer', {
          peer: String(peer.id),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    ready = true;

    const findPeer = (nodeId: string): ClientNode | undefined =>
      server.peers.commissioned.find(
        (p) => (p.peerAddress ? String(p.peerAddress.nodeId) : String(p.id)) === nodeId,
      );

    return {
      fabricId: loadedFabricId,

      snapshots: () => server.peers.commissioned.map(snapshotClientNode),

      peerAddresses: (nodeId) => {
        const peer = findPeer(nodeId);
        return peer ? extractPeerIps(peer) : [];
      },

      async commissionPeer(setupCtx, input): Promise<MatterPeerCommissionOutcome> {
        const peer = await commissionOnServer(server, input, true);
        attachPeer(peer);
        try {
          await peer.setStateOf('network', { autoSubscribe: true, isDisabled: false });
        } catch (err) {
          setupCtx.log.warn('Failed to enable autoSubscribe for newly commissioned Matter peer', {
            peer: String(peer.id),
            error: err instanceof Error ? err.message : String(err),
          });
        }
        const snapshot = snapshotClientNode(peer);
        const peerRecord = buildPeerRecord(peer, snapshot, loadedFabricId, input.foundKey);
        const fabricStorage = driver.exportFabricSnapshot();
        setupCtx.log.info('Matter peer added to controller fabric', {
          fabricId: loadedFabricId,
          peerNodeId: peerRecord.nodeId,
          deviceName: peerRecord.deviceName,
        });
        return { peer: peerRecord, snapshot, fabricStorage };
      },

      async decommissionPeer(removeCtx, nodeId): Promise<MatterStorageSnapshot> {
        const peer = findPeer(nodeId);
        if (peer) {
          await decommissionOrDeletePeer(removeCtx, peer);
        }
        return driver.exportFabricSnapshot();
      },

      async execute(nodeId, operation): Promise<void> {
        const peer = findPeer(nodeId);
        if (!peer) {
          throw new PeerUnreachableError(Seconds(5));
        }
        const ep = peer.endpoints.for(operation.endpointNumber);
        if (operation.kind === 'write') {
          await ep.setStateOf(operation.cluster, operation.values as Record<string, never>);
          return;
        }
        const commands = ep.commandsOf(operation.cluster);
        const fn = commands[operation.command];
        if (typeof fn !== 'function') {
          throw new StatusResponseError(
            `Unsupported command ${operation.cluster}.${operation.command}`,
            Status.UnsupportedCommand,
          );
        }
        await fn(operation.args);
      },

      async reconnect(nodeId): Promise<void> {
        const peer = findPeer(nodeId);
        if (!peer) return;
        if (peer.lifecycle.connectionState === NodeConnectionState.Disconnected) {
          await peer.start();
        }
      },

      exportFabricStorage: () => driver.exportFabricSnapshot(),

      async close(): Promise<void> {
        ready = false;
        for (const fn of cleanups) fn();
        cleanups.length = 0;
        try {
          await server.close();
        } finally {
          detachLog();
        }
      },
    };
  },

  async removeAll(ctx, config): Promise<void> {
    const detachLog = attachMatterLogger(ctx.log);
    const { server } = await createControllerServer({
      controllerId: config.controllerId,
      adminFabricLabel: config.adminFabricLabel,
      port: config.controllerPort ?? MATTER_CONTROLLER_PORT,
      store: ctx.store ?? null,
      sealedSnapshot: config.fabricStorage,
      scheduleTimer: (fn, ms) => ctx.setTimeout(fn, ms),
      autoStartCommissionedPeers: false,
    });

    try {
      await verifyLoadedFabricId(server, config.fabricId);
      await server.start();
      for (const peer of [...server.peers.commissioned]) {
        await decommissionOrDeletePeer(ctx, peer);
      }
    } catch (err) {
      ctx.log.warn('Error while unpairing Matter peers during instance removal', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      await server.close().catch(() => {});
      await ctx.store?.clear?.('matter:');
      detachLog();
    }
  },
};
