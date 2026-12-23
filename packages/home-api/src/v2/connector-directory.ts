/**
 * Home API 2.47 with connector setup. The local catalogue, the equipment already set up and the caller's unfinished setups.
 * Ask discovery separately for nearby equipment (including support and lastScanAt). Neither read starts a scan,
 * downloads a connector, asks an assistant or starts learning. Only discovery.support can offer learning.
 *
 * A family id names a capability, even on an empty box. A connection id names one installed bridge, interface
 * or endpoint in this home. A device id names one of its Home devices. Never infer setup from a driver's state.
 * Keep loading pages with after = next and concatenate both arrays. pending is the same on every page.
 */
import { z } from 'zod';
import {
  BrandSlug,
  ConnectorActionKey,
  ConnectorId,
  Count,
  DeviceId,
  HueBridgeId,
  Label,
  Maker,
  Name,
  Timestamp,
} from '../common.js';
import { HomeNetworkAddress } from '../setup.js';
import { ConnectorByAddress, DevicePort, DeviceUnit } from './connector-address.js';
import {
  ConnectorOrigin,
  ConnectorProblem,
  ConnectorSetupId,
  ConnectorState,
  HOME_CONNECTOR_SETUP_MINOR,
} from './connectors.js';
import { PushFamily } from './push-setup.js';

export const HOME_CONNECTOR_DIRECTORY_MINOR = HOME_CONNECTOR_SETUP_MINOR;
export const HUE_FAMILY = 'c-philips-hue';
export const ConnectorFamilyId = z.union([ConnectorId, PushFamily]);
export type ConnectorFamilyId = z.infer<typeof ConnectorFamilyId>;
export const ConnectionId = z.string().regex(/^[a-z0-9][a-z0-9:._-]{1,127}$/);
export type ConnectionId = z.infer<typeof ConnectionId>;

/** Model evidence never follows from a family match. An unlisted model has no verification here. */
export const ConnectorModel = z.strictObject({
  model: Label,
  evidence: z.enum(['simulated', 'hardware']),
});
export type ConnectorModel = z.infer<typeof ConnectorModel>;

/** Facts for apps to translate. reads and controls are the manifest's value and action keys, not grants.
 * Available downloads without a manifest have null capabilities. setup names existing calls, still role gated.
 * A signed download needs a matching discovery. Only installed connectors read locally without Link.
 */
export const ConnectorFamily = z.strictObject({
  id: ConnectorFamilyId,
  maker: z.union([Maker, PushFamily]),
  title: Name,
  brand: BrandSlug,
  origin: ConnectorOrigin,
  installed: z.boolean(),
  local: z.boolean(),
  protocols: z.array(Label).max(8),
  aliases: z.array(Label).max(8),
  models: z.array(ConnectorModel).max(32),
  reads: z.array(BrandSlug).max(64).nullable(),
  controls: z.array(ConnectorActionKey).max(16).nullable(),
  setup: z
    .array(
      z.enum([
        'discovery.add',
        'discovery.addManual',
        'sources.set',
        'zigbee.permitJoin',
        'matter.commission',
        'connectors.guide',
        'knx.mapping',
        'connectors.install',
        'push.setup',
        'connections.setup',
        /* From 2.61. */
        'connectors.address',
      ]),
    )
    .max(6),
  requires: z
    .array(
      z.enum([
        'hue_bridge',
        'link_button',
        'knx_interface',
        'free_tunnel',
        'group_addresses',
        'zigbee_coordinator',
        'setup_code',
        'network_ready',
        'local_api',
        'modbus_tcp',
        'p1_cable',
        'mqtt_broker',
        'esphome_key',
        'owner',
        'own_link',
        'matching_device',
        'local_api_key',
        'local_account',
        'home_address',
        /* From 2.61: a box between the device and the network (a MODBUS 40 with its gateway, an Airios bridge). */
        'network_gateway',
      ]),
    )
    .max(8),
  limits: z
    .array(
      z.enum([
        'bridge_v2',
        'eight_bridges',
        'no_bluetooth',
        'mapping_required',
        'supported_clusters',
        'local_api_v1',
        'read_only',
        'equipment_profile',
        'sleeping_push',
        'fresh_reports',
        'action_permissions',
        'model_dependent',
        'details_after_install',
        'no_live_video',
        'readable_on_network',
        'one_app_at_a_time',
      ]),
    )
    .max(8),
  /**
   * From 2.62: whether anyone ran it on the real thing. `simulated`: only against a made-up device, so an app says that this
   * home would be among the first. Absent below 2.62.
   */
  tried: z.enum(['real', 'simulated']).optional(),
  /** From 2.61: its devices can be added by address (`connectors.address`). Absent for the others and below 2.61. */
  byAddress: ConnectorByAddress.optional(),
});
export type ConnectorFamily = z.infer<typeof ConnectorFamily>;

/** The per-target state. Disabled and temporarily unreachable equipment remain here. A missing row means
 * no saved target. deviceIds holds the first 256, devices is the total. Push endpoints follow push.setup rights.
 */
export const ConnectorConnection = z.strictObject({
  id: ConnectionId,
  family: ConnectorFamilyId,
  name: Name,
  address: HomeNetworkAddress.nullable(),
  bridgeId: HueBridgeId.nullable(),
  readiness: z.enum(['ready', 'disabled', 'needs_mapping', 'needs_setup']),
  state: ConnectorState,
  problem: ConnectorProblem.nullable(),
  lastAt: Timestamp.nullable(),
  devices: Count,
  deviceIds: z.array(DeviceId).max(256),
  /**
   * From 2.61, for a device `connectors.address` can move: where it is now. Null: it has none, or Home finds it by itself
   * on each connection, so leave that field empty.
   */
  port: DevicePort.nullable().optional(),
  unit: DeviceUnit.nullable().optional(),
});
export type ConnectorConnection = z.infer<typeof ConnectorConnection>;

const Page = z.string().regex(/^o\d{1,7}$/);
export const ConnectorsDirectoryInput = z.strictObject({ after: Page.optional() });
export type ConnectorsDirectoryInput = z.infer<typeof ConnectorsDirectoryInput>;
export const ConnectorsDirectoryOutput = z.strictObject({
  families: z.array(ConnectorFamily).max(128),
  connections: z.array(ConnectorConnection).max(128),
  pending: z
    .array(
      z.strictObject({
        setup: ConnectorSetupId,
        family: z.literal(HUE_FAMILY),
        name: Name,
        address: HomeNetworkAddress,
        expires: Timestamp,
      }),
    )
    .max(8),
  next: Page.nullable(),
});
export type ConnectorsDirectoryOutput = z.infer<typeof ConnectorsDirectoryOutput>;
