// Philips Hue CLIP API v2 types, configuration schema, and host/bridge-id helpers.
import { isIP } from 'node:net';
import { z } from 'zod';

export const HUE_DEFAULT_PORT = 443;

/** Normalizes a Hue bridge ID (16 hex characters) to lowercase without separators, or null if invalid. */
export function normalizeBridgeId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[:\-\s]/g, '').toLowerCase();
  return /^[0-9a-f]{16}$/.test(cleaned) ? cleaned : null;
}

/** Normalizes a SHA-256 certificate fingerprint to 64 uppercase hex digits, or null if invalid. */
export function normalizeCertPin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[:\s]/g, '').toUpperCase();
  return /^[0-9A-F]{64}$/.test(cleaned) ? cleaned : null;
}

/** Formats a host (wrapping bare IPv6 literals in brackets) and optional non-default port for HTTPS URLs. */
export function formatHueOrigin(host: string, port: number = HUE_DEFAULT_PORT): string {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const bracketed = isIP(bare) === 6 ? `[${bare}]` : bare;
  return port === HUE_DEFAULT_PORT ? `https://${bracketed}` : `https://${bracketed}:${port}`;
}

/**
 * Parses a user-entered bridge address (`192.0.2.10`, `192.0.2.10:8443`, `[2001:db8::10]`, `https://192.0.2.10`).
 * Returns null if the input is empty or not a valid host/URL.
 */
export function parseHueHostInput(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Strip any leading scheme so URL parsing handles IPv4, IPv6, and hostnames consistently.
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : isIP(trimmed) === 6
      ? `https://[${trimmed}]`
      : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (!parsed.hostname) return null;
  const port = parsed.port ? Number(parsed.port) : HUE_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host =
    parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  return { host, port };
}

export const HueTlsConfigSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('signify_ca') }),
  z.object({
    mode: z.literal('pinned'),
    certSha256: z
      .string()
      .transform((s) => s.replace(/[:\s]/g, '').toUpperCase())
      .refine((s) => /^[0-9A-F]{64}$/.test(s), { message: 'Expected 64-character SHA-256 hex fingerprint' }),
  }),
]);
export type HueTlsConfig = z.infer<typeof HueTlsConfigSchema>;

export const HueConfigSchema = z.object({
  bridgeId: z
    .string()
    .transform((s) => s.replace(/[:\-\s]/g, '').toLowerCase())
    .refine((s) => /^[0-9a-f]{16}$/.test(s), { message: 'Expected 16-character Hue bridge ID' }),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(HUE_DEFAULT_PORT),
  appKey: z.string().min(1).max(256),
  clientKey: z.string().min(1).max(256).optional(),
  name: z.string().min(1).max(120),
  modelId: z.string().max(64).nullable().default(null),
  tls: HueTlsConfigSchema,
});
export type HueConfig = z.infer<typeof HueConfigSchema>;

// ---------------------------------------------------------------------------------------------------------------
// CLIP API v2 resource types (from Signify's Hue CLIP API v2 specification)
// ---------------------------------------------------------------------------------------------------------------

export interface HueResourceRef {
  rid: string;
  rtype: string;
}

export interface HueXy {
  x: number;
  y: number;
}

export interface HueGamut {
  red: HueXy;
  green: HueXy;
  blue: HueXy;
}

export interface HueDeviceResource {
  id: string;
  type: 'device';
  product_data?: {
    model_id?: string;
    manufacturer_name?: string;
    product_name?: string;
    product_archetype?: string;
    software_version?: string;
  };
  metadata?: {
    name?: string;
    archetype?: string;
  };
  services?: HueResourceRef[];
}

export interface HueLightResource {
  id: string;
  type: 'light';
  owner?: HueResourceRef;
  metadata?: {
    name?: string;
    archetype?: string;
  };
  on?: {
    on: boolean;
  };
  dimming?: {
    brightness: number;
    min_dim_level?: number;
  };
  color_temperature?: {
    mirek?: number | null;
    mirek_valid?: boolean;
    mirek_schema?: {
      mirek_minimum: number;
      mirek_maximum: number;
    };
  };
  color?: {
    xy?: HueXy;
    gamut?: HueGamut;
    gamut_type?: 'A' | 'B' | 'C' | 'other' | string;
  };
}

export interface HueGroupedLightResource {
  id: string;
  type: 'grouped_light';
  owner?: HueResourceRef;
  on?: {
    on: boolean;
  };
  dimming?: {
    brightness: number;
  };
  color_temperature?: Record<string, unknown>;
  color?: Record<string, unknown>;
}

export interface HueGroupResource {
  id: string;
  type: 'room' | 'zone';
  metadata?: {
    name?: string;
    archetype?: string;
  };
  children?: HueResourceRef[];
  services?: HueResourceRef[];
}

export interface HueSceneResource {
  id: string;
  type: 'scene';
  metadata?: {
    name?: string;
  };
  group?: HueResourceRef;
  status?: {
    active?: 'inactive' | 'static' | 'dynamic_palette' | string;
    last_recall?: string;
  };
}

export interface HueMotionResource {
  id: string;
  type: 'motion';
  owner?: HueResourceRef;
  enabled?: boolean;
  motion?: {
    motion?: boolean;
    motion_valid?: boolean;
    motion_report?: {
      changed?: string;
      motion: boolean;
    };
  };
}

export interface HueTemperatureResource {
  id: string;
  type: 'temperature';
  owner?: HueResourceRef;
  enabled?: boolean;
  temperature?: {
    temperature?: number;
    temperature_valid?: boolean;
    temperature_report?: {
      changed?: string;
      temperature: number;
    };
  };
}

export interface HueLightLevelResource {
  id: string;
  type: 'light_level';
  owner?: HueResourceRef;
  enabled?: boolean;
  light?: {
    light_level?: number;
    light_level_valid?: boolean;
    light_level_report?: {
      changed?: string;
      light_level: number;
    };
  };
}

export interface HueContactResource {
  id: string;
  type: 'contact';
  owner?: HueResourceRef;
  enabled?: boolean;
  contact_report?: {
    changed?: string;
    state?: 'contact' | 'no_contact' | string;
  };
}

export interface HueButtonResource {
  id: string;
  type: 'button';
  owner?: HueResourceRef;
  metadata?: {
    control_id?: number;
  };
  button?: {
    last_event?: string;
    button_report?: {
      updated?: string;
      event?: string;
    };
    event_values?: string[];
  };
}

export interface HueDevicePowerResource {
  id: string;
  type: 'device_power';
  owner?: HueResourceRef;
  power_state?: {
    battery_state?: 'normal' | 'low' | 'critical' | string;
    battery_level?: number;
  };
}

export interface HueConnectivityResource {
  id: string;
  type: 'zigbee_connectivity' | 'zgp_connectivity' | 'wifi_connectivity';
  owner?: HueResourceRef;
  status?: 'connected' | 'disconnected' | 'connectivity_issue' | 'unidirectional_incoming' | string;
}

export interface HueBridgeResource {
  id: string;
  type: 'bridge';
  owner?: HueResourceRef;
  bridge_id?: string;
}

export interface HueGenericResource {
  id: string;
  type: string;
  [key: string]: unknown;
}

export type HueAnyResource =
  | HueDeviceResource
  | HueLightResource
  | HueGroupedLightResource
  | HueGroupResource
  | HueSceneResource
  | HueMotionResource
  | HueTemperatureResource
  | HueLightLevelResource
  | HueContactResource
  | HueButtonResource
  | HueDevicePowerResource
  | HueConnectivityResource
  | HueBridgeResource
  | HueGenericResource;

export interface HueClipError {
  description?: string;
}

export interface HueClipResponse<T = HueAnyResource> {
  errors?: HueClipError[];
  data?: T[];
}

export interface HueSseEnvelope {
  id?: string;
  creationtime?: string;
  type?: 'update' | 'add' | 'delete' | 'error' | string;
  data?: HueAnyResource[];
}

export interface HueBridgeConfigV1 {
  name?: string;
  bridgeid?: string;
  modelid?: string;
  swversion?: string;
  apiversion?: string;
}

export interface HueAuthResponseItem {
  success?: {
    username?: string;
    clientkey?: string;
  };
  error?: {
    type?: number;
    address?: string;
    description?: string;
  };
}
