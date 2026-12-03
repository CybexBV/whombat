// Open Coordinator Backup (zigpy/open-coordinator-backup v1) parsing, validation, adapter normalisation,
// and cryptographic random network generation for new Zigbee networks.
import { randomBytes } from 'node:crypto';
import {
  type OpenCoordinatorBackup,
  openCoordinatorBackupSchema,
  ZIGBEE_DEFAULT_CHANNEL,
  type ZigbeeAdapterKind,
  type ZigbeeNetworkConfig,
} from './types.js';

/** Default PAN ID used by older Zigbee2MQTT configs; avoid generating it for fresh networks. */
const AVOIDED_PAN_IDS = new Set([0x0000, 0x1a62, 0xffff]);

/** Minimum EZSP version accepted by zigbee-herdsman's EmberAdapter.getStoredBackup(). */
const EMBER_DEFAULT_EZSP_VERSION = 13;
const EMBER_MIN_EZSP_VERSION = 12;

export function hexToBytes(hex: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes;
}

export function normalizeIeeeAddr(raw: string): string {
  const hex = stripHex(raw);
  return `0x${hex.padStart(16, '0')}`;
}

function stripHex(raw: string): string {
  return raw.trim().replace(/^0x/i, '').replace(/[:-]/g, '').toLowerCase();
}

function isExactHex(raw: string, hexChars: number): boolean {
  return raw.length === hexChars && /^[0-9a-f]+$/.test(raw);
}

/** Generates cryptographically random network credentials and picks a Wi-Fi-friendly Zigbee channel. */
export function generateNewNetworkConfig(channel = ZIGBEE_DEFAULT_CHANNEL): ZigbeeNetworkConfig {
  let panId = 0;
  do {
    const buf = randomBytes(2);
    panId = buf.readUInt16BE(0);
  } while (AVOIDED_PAN_IDS.has(panId));

  let extendedPanId = '';
  do {
    extendedPanId = randomBytes(8).toString('hex');
  } while (
    extendedPanId === '0000000000000000' ||
    extendedPanId === 'ffffffffffffffff' ||
    extendedPanId === 'dddddddddddddddd'
  );

  let networkKey = '';
  do {
    networkKey = randomBytes(16).toString('hex');
  } while (
    networkKey === '00000000000000000000000000000000' ||
    networkKey === 'ffffffffffffffffffffffffffffffff'
  );

  const safeChannel =
    Number.isInteger(channel) && channel >= 11 && channel <= 26 ? channel : ZIGBEE_DEFAULT_CHANNEL;
  return {
    panId,
    extendedPanId,
    channel: safeChannel,
    networkKey,
  };
}

export type ParseBackupResult =
  | {
      ok: true;
      network: ZigbeeNetworkConfig;
      backup: OpenCoordinatorBackup;
      coordinatorIeee: string;
    }
  | {
      ok: false;
      detail: string;
    };

/**
 * Parses and validates an Open Coordinator Backup JSON file exported by Home Assistant ZHA or Zigbee2MQTT.
 * Normalises minor field differences (optional `0x`/colons in hex, optional `metadata.internal`, `link_key: null`).
 */
export function parseOpenCoordinatorBackup(
  rawText: string,
  nowIso = new Date().toISOString(),
): ParseBackupResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, detail: 'File is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, detail: 'Backup must be a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  const metaRaw = obj.metadata;
  if (!metaRaw || typeof metaRaw !== 'object' || Array.isArray(metaRaw)) {
    return { ok: false, detail: 'Missing metadata section in backup file.' };
  }
  const meta = metaRaw as Record<string, unknown>;
  if (meta.format !== 'zigpy/open-coordinator-backup') {
    return { ok: false, detail: `Unsupported backup format: ${String(meta.format ?? 'missing')}.` };
  }
  if (meta.version !== 1) {
    return {
      ok: false,
      detail: `Unsupported open coordinator backup version: ${String(meta.version ?? 'missing')}.`,
    };
  }

  if (typeof obj.coordinator_ieee !== 'string') {
    return { ok: false, detail: 'Missing coordinator_ieee.' };
  }
  const coordinatorIeeeHex = stripHex(obj.coordinator_ieee);
  if (!isExactHex(coordinatorIeeeHex, 16)) {
    return { ok: false, detail: 'Invalid coordinator_ieee (expected 8-byte hex).' };
  }

  if (typeof obj.pan_id !== 'string') {
    return { ok: false, detail: 'Missing pan_id.' };
  }
  const panHex = stripHex(obj.pan_id).padStart(4, '0');
  if (!isExactHex(panHex, 4)) {
    return { ok: false, detail: 'Invalid pan_id (expected 2-byte hex).' };
  }
  const panId = Number.parseInt(panHex, 16);
  if (panId < 1 || panId >= 0xffff) {
    return { ok: false, detail: 'PAN ID must be between 0x0001 and 0xFFFE.' };
  }

  if (typeof obj.extended_pan_id !== 'string') {
    return { ok: false, detail: 'Missing extended_pan_id.' };
  }
  const extendedPanHex = stripHex(obj.extended_pan_id);
  if (
    !isExactHex(extendedPanHex, 16) ||
    extendedPanHex === '0000000000000000' ||
    extendedPanHex === 'ffffffffffffffff'
  ) {
    return { ok: false, detail: 'Invalid extended_pan_id (expected non-zero 8-byte hex).' };
  }

  const channel = obj.channel;
  if (typeof channel !== 'number' || !Number.isInteger(channel) || channel < 11 || channel > 26) {
    return { ok: false, detail: 'Invalid Zigbee channel (expected integer 11 to 26).' };
  }

  const rawMask = Array.isArray(obj.channel_mask)
    ? obj.channel_mask.filter(
        (c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 11 && c <= 26,
      )
    : [];
  const channelMask = rawMask.length > 0 ? rawMask : [channel];

  const keyRaw = obj.network_key;
  if (!keyRaw || typeof keyRaw !== 'object' || Array.isArray(keyRaw)) {
    return { ok: false, detail: 'Missing network_key section.' };
  }
  const keyObj = keyRaw as Record<string, unknown>;
  if (typeof keyObj.key !== 'string') {
    return { ok: false, detail: 'Missing network_key.key.' };
  }
  const networkKeyHex = stripHex(keyObj.key);
  if (!isExactHex(networkKeyHex, 32)) {
    return { ok: false, detail: 'Invalid network_key.key (expected 16-byte hex).' };
  }
  const seqNum =
    typeof keyObj.sequence_number === 'number' &&
    Number.isInteger(keyObj.sequence_number) &&
    keyObj.sequence_number >= 0
      ? keyObj.sequence_number
      : 0;
  const frameCounter =
    typeof keyObj.frame_counter === 'number' &&
    Number.isInteger(keyObj.frame_counter) &&
    keyObj.frame_counter >= 0
      ? keyObj.frame_counter
      : 0;

  const securityLevel =
    typeof obj.security_level === 'number' &&
    Number.isInteger(obj.security_level) &&
    obj.security_level >= 0 &&
    obj.security_level <= 7
      ? obj.security_level
      : 5;
  const nwkUpdateId =
    typeof obj.nwk_update_id === 'number' &&
    Number.isInteger(obj.nwk_update_id) &&
    obj.nwk_update_id >= 0 &&
    obj.nwk_update_id <= 255
      ? obj.nwk_update_id
      : 0;

  if (obj.devices !== undefined && !Array.isArray(obj.devices)) {
    return { ok: false, detail: 'devices must be an array.' };
  }
  const rawDevices = Array.isArray(obj.devices) ? obj.devices : [];
  const devices: OpenCoordinatorBackup['devices'] = [];
  for (let i = 0; i < rawDevices.length; i++) {
    const item = rawDevices[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, detail: `Invalid device entry at index ${i}.` };
    }
    const d = item as Record<string, unknown>;
    if (typeof d.ieee_address !== 'string') {
      return { ok: false, detail: `Missing ieee_address on device ${i}.` };
    }
    const devIeee = stripHex(d.ieee_address);
    if (!isExactHex(devIeee, 16)) {
      return { ok: false, detail: `Invalid ieee_address on device ${i}.` };
    }
    let nwkAddr: string | null = null;
    if (typeof d.nwk_address === 'string' && d.nwk_address.trim()) {
      const stripped = stripHex(d.nwk_address);
      if (!/^[0-9a-f]{1,4}$/.test(stripped)) {
        return { ok: false, detail: `Invalid nwk_address on device ${i}.` };
      }
      nwkAddr = stripped;
    } else if (
      typeof d.nwk_address === 'number' &&
      Number.isInteger(d.nwk_address) &&
      d.nwk_address >= 0 &&
      d.nwk_address <= 0xffff
    ) {
      nwkAddr = d.nwk_address.toString(16);
    }

    let linkKey: OpenCoordinatorBackup['devices'][number]['link_key'];
    if (d.link_key && typeof d.link_key === 'object' && !Array.isArray(d.link_key)) {
      const lk = d.link_key as Record<string, unknown>;
      if (typeof lk.key !== 'string') {
        return { ok: false, detail: `Invalid link_key on device ${i}.` };
      }
      const lkHex = stripHex(lk.key);
      if (!isExactHex(lkHex, 32)) {
        return { ok: false, detail: `Invalid link_key length on device ${i}.` };
      }
      linkKey = {
        key: lkHex,
        rx_counter:
          typeof lk.rx_counter === 'number' && Number.isInteger(lk.rx_counter) && lk.rx_counter >= 0
            ? lk.rx_counter
            : 0,
        tx_counter:
          typeof lk.tx_counter === 'number' && Number.isInteger(lk.tx_counter) && lk.tx_counter >= 0
            ? lk.tx_counter
            : 0,
      };
    }

    devices.push({
      nwk_address: nwkAddr,
      ieee_address: devIeee,
      is_child: typeof d.is_child === 'boolean' ? d.is_child : false,
      ...(linkKey ? { link_key: linkKey } : {}),
    });
  }

  const stackSpecificRaw =
    obj.stack_specific && typeof obj.stack_specific === 'object' && !Array.isArray(obj.stack_specific)
      ? (obj.stack_specific as Record<string, unknown>)
      : undefined;
  const stackSpecific: OpenCoordinatorBackup['stack_specific'] = {};
  if (stackSpecificRaw?.zstack && typeof stackSpecificRaw.zstack === 'object') {
    const zs = stackSpecificRaw.zstack as Record<string, unknown>;
    const seed = typeof zs.tclk_seed === 'string' ? stripHex(zs.tclk_seed) : undefined;
    if (seed && isExactHex(seed, 32)) {
      stackSpecific.zstack = { tclk_seed: seed };
    }
  }
  if (stackSpecificRaw?.ezsp && typeof stackSpecificRaw.ezsp === 'object') {
    const ez = stackSpecificRaw.ezsp as Record<string, unknown>;
    const hashed = typeof ez.hashed_tclk === 'string' ? stripHex(ez.hashed_tclk) : undefined;
    if (hashed && isExactHex(hashed, 32)) {
      stackSpecific.ezsp = { hashed_tclk: hashed };
    }
  }

  const internalRaw =
    meta.internal && typeof meta.internal === 'object' && !Array.isArray(meta.internal)
      ? (meta.internal as Record<string, unknown>)
      : {};
  const internal: OpenCoordinatorBackup['metadata']['internal'] = {
    ...internalRaw,
    date: typeof internalRaw.date === 'string' && internalRaw.date.trim() ? internalRaw.date.trim() : nowIso,
    ...(typeof internalRaw.znpVersion === 'number' && Number.isInteger(internalRaw.znpVersion)
      ? { znpVersion: internalRaw.znpVersion }
      : {}),
    ...(typeof internalRaw.ezspVersion === 'number' && Number.isInteger(internalRaw.ezspVersion)
      ? { ezspVersion: internalRaw.ezspVersion }
      : {}),
  };

  const normalized = openCoordinatorBackupSchema.safeParse({
    metadata: {
      format: 'zigpy/open-coordinator-backup',
      version: 1,
      source:
        typeof meta.source === 'string' && meta.source.trim()
          ? meta.source.trim().slice(0, 200)
          : 'open-coordinator-backup',
      internal,
    },
    ...(stackSpecific.zstack || stackSpecific.ezsp ? { stack_specific: stackSpecific } : {}),
    coordinator_ieee: coordinatorIeeeHex,
    pan_id: panHex,
    extended_pan_id: extendedPanHex,
    security_level: securityLevel,
    nwk_update_id: nwkUpdateId,
    channel,
    channel_mask: channelMask,
    network_key: {
      key: networkKeyHex,
      sequence_number: seqNum,
      frame_counter: frameCounter,
    },
    devices,
  });

  if (!normalized.success) {
    return {
      ok: false,
      detail: normalized.error.issues[0]?.message ?? 'Invalid coordinator backup structure.',
    };
  }

  return {
    ok: true,
    network: {
      panId,
      extendedPanId: extendedPanHex,
      channel,
      networkKey: networkKeyHex,
    },
    backup: normalized.data,
    coordinatorIeee: `0x${coordinatorIeeeHex}`,
  };
}

/**
 * Ensures the unified backup JSON meets adapter-specific fields expected by zigbee-herdsman before restoring.
 * In particular, EmberAdapter requires `stack_specific.ezsp.hashed_tclk` and `metadata.internal.ezspVersion >= 12`,
 * which ZHA-exported or cross-stack (Z-Stack -> Ember) backups may omit.
 */
export function prepareBackupForAdapter(
  backup: OpenCoordinatorBackup,
  adapter: ZigbeeAdapterKind,
): OpenCoordinatorBackup {
  if (adapter !== 'ember') return backup;
  const existingEzspVersion = backup.metadata.internal.ezspVersion;
  const ezspVersion =
    typeof existingEzspVersion === 'number' && existingEzspVersion >= EMBER_MIN_EZSP_VERSION
      ? existingEzspVersion
      : EMBER_DEFAULT_EZSP_VERSION;
  const existingHashedTclk = backup.stack_specific?.ezsp?.hashed_tclk;
  const hashedTclk = existingHashedTclk ?? randomBytes(16).toString('hex');
  return {
    ...backup,
    metadata: {
      ...backup.metadata,
      internal: {
        ...backup.metadata.internal,
        ezspVersion,
      },
    },
    stack_specific: {
      ...backup.stack_specific,
      ezsp: {
        hashed_tclk: hashedTclk,
      },
    },
  };
}
