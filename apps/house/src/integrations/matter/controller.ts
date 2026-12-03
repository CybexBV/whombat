// Matter controller backend built on `@matter/main` (matter.js 0.18+ `ServerNode` + `ControllerBehavior` +
// `ClientNode` API) with no BLE or native addons and zero filesystem writes.
import {
  ChangeNotificationService,
  type ClientNode,
  ControllerBehavior,
  type Endpoint,
  NodeConnectionState,
  Seconds,
  ServerNode,
} from '@matter/main';
import { FabricAuthority } from '@matter/main/protocol';
import { VendorId } from '@matter/main/types';
import { z } from 'zod';
import type { InstanceStore, IntegrationContext } from '../integration.js';
import type {
  MatterClusterSnapshot,
  MatterEndpointSnapshot,
  MatterNodeSnapshot,
  MatterOperation,
} from './clusters.js';
import type { ParsedPairingCode } from './pairing.js';
import {
  createMatterEnvironment,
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

/**
 * Sealed instance configuration kept by the house service host.
 *
 * `fabricStorage` holds the initial matter.js KV snapshot (root CA certificate & private key, operational
 * credentials, fabric id, node ids, and peer descriptor) so a fresh start or backup restore always brings the
 * controller back without loose files on disk.
 */
export const MatterConfigSchema = z.object({
  controllerId: z.string().min(1).max(120),
  adminFabricLabel: z.string().min(1).max(32).default(DEFAULT_FABRIC_LABEL),
  /** Fixed UDP port bound by the Matter controller (defaults to `MATTER_CONTROLLER_PORT`, 5541). */
  controllerPort: z.number().int().min(1024).max(65535).optional(),
  fabricId: z.string().min(1).max(64).nullable(),
  adminNodeId: z.string().min(1).max(64).nullable(),
  peerNodeId: z.string().min(1).max(64),
  deviceName: z.string().min(1).max(120),
  vendorName: z.string().max(120).nullable(),
  productName: z.string().max(120).nullable(),
  serialNumber: z.string().max(120).nullable(),
  uniqueId: z.string().max(120).nullable(),
  /** Initial sealed matter.js storage snapshot captured at commissioning. */
  fabricStorage: MatterStorageSnapshotSchema,
});
export type MatterConfig = z.infer<typeof MatterConfigSchema>;

export interface MatterCommissionInput {
  controllerId: string;
  adminFabricLabel: string;
  pairing: ParsedPairingCode;
  /** Optional direct IP/host and port when the user typed an address or picked a discovered entry. */
  directHost: string | null;
  directPort: number | null;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface MatterCommissionOutcome {
  config: MatterConfig;
  uniqueKey: string;
  title: string;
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
}

export interface MatterRuntimeSession {
  /** Current snapshots for all commissioned peers on this controller. */
  snapshots(): MatterNodeSnapshot[];
  /** Executes a Matter cluster command or attribute write against a commissioned peer. */
  execute(nodeId: string, operation: MatterOperation): Promise<void>;
  /** Requests resubscription/reconnect for a peer whose subscription dropped. */
  reconnect(nodeId: string): Promise<void>;
  /** Closes all sessions, subscriptions, sockets, and storage cleanly. */
  close(): Promise<void>;
}

/**
 * Controller backend boundary. Production runs `MatterJsBackend` against `@matter/main`; tests inject a
 * recorded-reply fake backend so no real network sockets or devices are ever touched.
 */
export interface MatterControllerBackend {
  commission(ctx: IntegrationContext, input: MatterCommissionInput): Promise<MatterCommissionOutcome>;
  start(
    ctx: IntegrationContext,
    config: MatterConfig,
    callbacks: MatterRuntimeCallbacks,
  ): Promise<MatterRuntimeSession>;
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
  const deviceName = (nodeLabel ?? productName ?? vendorName ?? `Matter device ${snapshot.nodeId}`).slice(
    0,
    120,
  );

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
  seedSnapshot?: MatterStorageSnapshot | null;
  parentEnvironment?: import('@matter/main').Environment;
  autoStartCommissionedPeers?: boolean;
}): Promise<{ server: ServerNode; driver: WhombatMatterStorageDriver }> {
  const driver = new WhombatMatterStorageDriver({
    store: options.store ?? null,
    seedSnapshot: options.seedSnapshot ?? null,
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

/** Live `@matter/main` controller backend. */
export const matterJsBackend: MatterControllerBackend = {
  async commission(ctx, input): Promise<MatterCommissionOutcome> {
    const { server, driver } = await createControllerServer({
      controllerId: input.controllerId,
      adminFabricLabel: input.adminFabricLabel,
    });

    try {
      await server.start();
      const timeoutSec = Math.max(
        10,
        Math.round((input.timeoutMs || DEFAULT_COMMISSION_TIMEOUT_SECONDS * 1000) / 1000),
      );
      const timeout = Seconds(timeoutSec);

      let peer: ClientNode;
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
          ...(input.pairing.discriminator !== undefined
            ? { discriminator: input.pairing.discriminator }
            : {}),
          ...(input.pairing.vendorId !== undefined ? { vendorId: VendorId(input.pairing.vendorId) } : {}),
          ...(input.pairing.productId !== undefined ? { productId: input.pairing.productId } : {}),
          timeout,
          abort: input.signal,
          autoSubscribe: false,
          autoStateInitialize: true,
        });
        peer = descriptorPeer;
      } else {
        peer = await server.peers.commission({
          pairingCode: input.pairing.raw,
          timeout,
          abort: input.signal,
          autoSubscribe: false,
          autoStateInitialize: true,
        });
      }

      const snapshot = snapshotClientNode(peer);
      const meta = extractNodeMetadata(snapshot);
      const authority = server.env.maybeGet(FabricAuthority);
      const fabric = authority?.fabrics[0];
      const fabricId = fabric ? String(fabric.fabricId) : null;
      const adminNodeId = fabric ? String(fabric.nodeId) : null;

      await server.close();
      const fabricStorage = driver.exportSnapshot();

      const config: MatterConfig = {
        controllerId: input.controllerId,
        adminFabricLabel: input.adminFabricLabel,
        controllerPort: MATTER_CONTROLLER_PORT,
        fabricId,
        adminNodeId,
        peerNodeId: snapshot.nodeId,
        deviceName: meta.deviceName,
        vendorName: meta.vendorName,
        productName: meta.productName,
        serialNumber: meta.serialNumber,
        uniqueId: meta.uniqueId,
        fabricStorage,
      };

      const uniqueKey = buildNodeUniqueKey({
        vendorId: meta.vendorId,
        productId: meta.productId,
        uniqueId: meta.uniqueId,
        serialNumber: meta.serialNumber,
        fabricId,
        peerNodeId: snapshot.nodeId,
      });

      ctx.log.info('Matter node commissioned', {
        controllerId: input.controllerId,
        peerNodeId: snapshot.nodeId,
        deviceName: meta.deviceName,
      });

      return { config, uniqueKey, title: meta.deviceName, snapshot };
    } catch (err) {
      await server.close().catch(() => {});
      throw err;
    }
  },

  async start(ctx, config, callbacks): Promise<MatterRuntimeSession> {
    const { server } = await createControllerServer({
      controllerId: config.controllerId,
      adminFabricLabel: config.adminFabricLabel,
      port: config.controllerPort ?? MATTER_CONTROLLER_PORT,
      store: ctx.store ?? null,
      seedSnapshot: config.fabricStorage,
    });

    const cleanups: (() => void)[] = [];
    const observedPeers = new WeakSet<ClientNode>();

    const attachPeer = (peer: ClientNode): void => {
      if (observedPeers.has(peer)) return;
      observedPeers.add(peer);
      const nodeId = peer.peerAddress ? String(peer.peerAddress.nodeId) : config.peerNodeId;

      const onConn = (state: NodeConnectionState) => {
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
      if (change.kind === 'event') {
        const nodeId = peer.peerAddress ? String(peer.peerAddress.nodeId) : config.peerNodeId;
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
      callbacks.onNodeSnapshot(snapshotClientNode(peer));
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

    const findPeer = (nodeId: string): ClientNode | undefined =>
      server.peers.commissioned.find(
        (p) => (p.peerAddress ? String(p.peerAddress.nodeId) : String(p.id)) === nodeId,
      );

    return {
      snapshots: () => server.peers.commissioned.map(snapshotClientNode),

      async execute(nodeId, operation): Promise<void> {
        const peer = findPeer(nodeId);
        if (!peer) {
          throw new Error(`Matter peer ${nodeId} is not commissioned.`);
        }
        const ep = peer.endpoints.for(operation.endpointNumber);
        if (operation.kind === 'write') {
          await ep.setStateOf(operation.cluster, operation.values as Record<string, never>);
          return;
        }
        const commands = ep.commandsOf(operation.cluster);
        const fn = commands[operation.command];
        if (typeof fn !== 'function') {
          throw new Error(`Unsupported command ${operation.cluster}.${operation.command}`);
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

      async close(): Promise<void> {
        for (const fn of cleanups) fn();
        cleanups.length = 0;
        await server.close();
      },
    };
  },
};
