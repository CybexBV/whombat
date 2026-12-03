// Coordinator backup parsing (Open Coordinator Backup v1 and ZHA zigpy backup JSON), Zigbee2MQTT
// `database.db` validation and seeding for zigbee-herdsman, adapter preparation, and random network generation.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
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

/**
 * Safety margin added to the network key frame counter when preparing an imported backup for restore,
 * so devices never reject outgoing frames after the previous controller sent messages since the backup was taken.
 */
export const ZIGBEE_FRAME_COUNTER_MARGIN = 100_000;
const MAX_UINT32_FRAME_COUNTER = 0xfffffffe;

const VALID_HERDSMAN_TYPES = new Set([
  'Coordinator',
  'Router',
  'EndDevice',
  'Unknown',
  'GreenPower',
  'Group',
]);

export function hexToBytes(hex: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes;
}

/** Reverses the byte order of a hex string (`aabbcc` → `ccbbaa`). */
export function reverseHexBytes(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  return bytes.reverse().join('');
}

/**
 * Turns Whombat's extended PAN ID (big-endian, the order zigpy, Z-Stack's NIB and deCONZ show) into the bytes
 * herdsman's adapter compares with the stick. Herdsman's Ember driver compares and forms with the stick's raw
 * EZSP bytes, which are the reverse; Z-Stack and deCONZ take the big-endian order as it is.
 */
export function herdsmanExtendedPanId(extendedPanIdHex: string, adapter: ZigbeeAdapterKind): number[] {
  return hexToBytes(adapter === 'ember' ? reverseHexBytes(extendedPanIdHex) : extendedPanIdHex);
}

/**
 * The backup file herdsman reads to restore a moved network: adapter fields filled in, and for Ember the extended
 * PAN ID in the stick's byte order, so it matches the controller options and forms the network with the right id.
 */
export function backupForHerdsman(
  backup: OpenCoordinatorBackup,
  adapter: ZigbeeAdapterKind,
): OpenCoordinatorBackup {
  const ready = ensureAdapterBackupFields(backup, adapter);
  return adapter === 'ember'
    ? { ...ready, extended_pan_id: reverseHexBytes(ready.extended_pan_id) }
    : ready;
}

/**
 * True for a backup herdsman's own Ember driver wrote (Zigbee2MQTT on an Ember stick): it stores the extended PAN ID
 * and IEEE addresses in the stick's byte order (emberAdapter `backup()`), the reverse of everyone else's.
 */
function isHerdsmanEmberBackup(meta: Record<string, unknown>, internal: Record<string, unknown>): boolean {
  return (
    typeof meta.source === 'string' &&
    meta.source.trim().startsWith('zigbee-herdsman') &&
    typeof internal.ezspVersion === 'number'
  );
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

function isBlankIeee(hex16: string): boolean {
  return hex16 === '0000000000000000' || hex16 === 'ffffffffffffffff';
}

function parsePanId(raw: unknown): { panId: number; panHex: string } | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 0xfffe) {
    return { panId: raw, panHex: raw.toString(16).padStart(4, '0') };
  }
  if (typeof raw === 'string' && raw.trim()) {
    const panHex = stripHex(raw).padStart(4, '0');
    if (!isExactHex(panHex, 4)) return null;
    const panId = Number.parseInt(panHex, 16);
    if (panId < 1 || panId >= 0xffff) return null;
    return { panId, panHex };
  }
  return null;
}

function parseChannelMask(raw: unknown, fallbackChannel: number): number[] {
  if (Array.isArray(raw)) {
    const list = raw.filter(
      (c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 11 && c <= 26,
    );
    return list.length > 0 ? [...new Set(list)].sort((a, b) => a - b) : [fallbackChannel];
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    const channels: number[] = [];
    for (let ch = 11; ch <= 26; ch++) {
      if ((raw & (1 << ch)) !== 0) channels.push(ch);
    }
    return channels.length > 0 ? channels : [fallbackChannel];
  }
  return [fallbackChannel];
}

function parseNwkAddressHex(raw: unknown): string | null | 'invalid' {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    if (!raw.trim()) return null;
    const stripped = stripHex(raw);
    if (!/^[0-9a-f]{1,4}$/.test(stripped)) return 'invalid';
    return stripped;
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 0xffff) {
    return raw.toString(16);
  }
  return 'invalid';
}

function extractStackSpecific(raw: unknown): OpenCoordinatorBackup['stack_specific'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: NonNullable<OpenCoordinatorBackup['stack_specific']> = {};
  if (obj.zstack && typeof obj.zstack === 'object' && !Array.isArray(obj.zstack)) {
    const zs = obj.zstack as Record<string, unknown>;
    const seed = typeof zs.tclk_seed === 'string' ? stripHex(zs.tclk_seed) : undefined;
    if (seed && isExactHex(seed, 32)) {
      out.zstack = { tclk_seed: seed };
    }
  }
  if (obj.ezsp && typeof obj.ezsp === 'object' && !Array.isArray(obj.ezsp)) {
    const ez = obj.ezsp as Record<string, unknown>;
    const hashed = typeof ez.hashed_tclk === 'string' ? stripHex(ez.hashed_tclk) : undefined;
    if (hashed && isExactHex(hashed, 32)) {
      out.ezsp = { hashed_tclk: hashed };
    }
  }
  return out.zstack || out.ezsp ? out : undefined;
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
      sourceFormat: 'open-coordinator' | 'zha-zigpy';
      network: ZigbeeNetworkConfig;
      backup: OpenCoordinatorBackup;
      coordinatorIeee: string;
    }
  | {
      ok: false;
      detail: string;
    };

/**
 * Parses and validates a Zigbee coordinator backup JSON exported by either:
 * - Open Coordinator Backup v1 (`zigpy/open-coordinator-backup`, used by Zigbee2MQTT and open backup tools), or
 * - Home Assistant ZHA's native backup download (`version`, `backup_time`, `network_info`, `node_info`).
 */
export function parseCoordinatorBackup(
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
  if (obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)) {
    return parseOpenCoordinatorFormat(obj, nowIso);
  }
  if (obj.network_info && typeof obj.network_info === 'object' && !Array.isArray(obj.network_info)) {
    return parseZhaZigpyFormat(obj, nowIso);
  }
  return {
    ok: false,
    detail:
      'Unrecognised backup format (expected an Open Coordinator Backup or Home Assistant ZHA backup JSON).',
  };
}

/** Alias retained for callers expecting the previous function name; accepts both Open Coordinator and ZHA backups. */
export const parseOpenCoordinatorBackup = parseCoordinatorBackup;

function parseOpenCoordinatorFormat(obj: Record<string, unknown>, nowIso: string): ParseBackupResult {
  const meta = obj.metadata as Record<string, unknown>;
  if (meta.format !== 'zigpy/open-coordinator-backup') {
    return { ok: false, detail: `Unsupported backup format: ${String(meta.format ?? 'missing')}.` };
  }
  if (meta.version !== 1) {
    return {
      ok: false,
      detail: `Unsupported open coordinator backup version: ${String(meta.version ?? 'missing')}.`,
    };
  }

  const internalRaw =
    meta.internal && typeof meta.internal === 'object' && !Array.isArray(meta.internal)
      ? (meta.internal as Record<string, unknown>)
      : {};
  // Herdsman's Ember backups hold ids in the stick's byte order: turn them into the standard order first.
  const stickOrder = isHerdsmanEmberBackup(meta, internalRaw);
  const standardHex = (hex: string) => (stickOrder ? reverseHexBytes(hex) : hex);

  if (typeof obj.coordinator_ieee !== 'string') {
    return { ok: false, detail: 'Missing coordinator_ieee.' };
  }
  const coordinatorIeeeHex = standardHex(stripHex(obj.coordinator_ieee));
  if (!isExactHex(coordinatorIeeeHex, 16) || isBlankIeee(coordinatorIeeeHex)) {
    return { ok: false, detail: 'Invalid coordinator_ieee (expected non-zero 8-byte hex).' };
  }

  const pan = parsePanId(obj.pan_id);
  if (!pan) {
    return { ok: false, detail: 'Invalid pan_id (expected 2-byte hex between 0x0001 and 0xFFFE).' };
  }

  if (typeof obj.extended_pan_id !== 'string') {
    return { ok: false, detail: 'Missing extended_pan_id.' };
  }
  const extendedPanHex = standardHex(stripHex(obj.extended_pan_id));
  if (!isExactHex(extendedPanHex, 16) || isBlankIeee(extendedPanHex)) {
    return { ok: false, detail: 'Invalid extended_pan_id (expected non-zero 8-byte hex).' };
  }

  const channel = obj.channel;
  if (typeof channel !== 'number' || !Number.isInteger(channel) || channel < 11 || channel > 26) {
    return { ok: false, detail: 'Invalid Zigbee channel (expected integer 11 to 26).' };
  }
  const channelMask = parseChannelMask(obj.channel_mask, channel);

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
    keyObj.sequence_number >= 0 &&
    keyObj.sequence_number <= 255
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
    const devIeee = standardHex(stripHex(d.ieee_address));
    if (!isExactHex(devIeee, 16)) {
      return { ok: false, detail: `Invalid ieee_address on device ${i}.` };
    }
    const nwkAddr = parseNwkAddressHex(d.nwk_address);
    if (nwkAddr === 'invalid') {
      return { ok: false, detail: `Invalid nwk_address on device ${i}.` };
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

  const stackSpecific = extractStackSpecific(obj.stack_specific);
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

  return finalizeParsedBackup('open-coordinator', pan, {
    metadata: {
      format: 'zigpy/open-coordinator-backup',
      version: 1,
      source:
        typeof meta.source === 'string' && meta.source.trim()
          ? meta.source.trim().slice(0, 200)
          : 'open-coordinator-backup',
      internal,
    },
    ...(stackSpecific ? { stack_specific: stackSpecific } : {}),
    coordinator_ieee: coordinatorIeeeHex,
    pan_id: pan.panHex,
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
}

/**
 * Parses Home Assistant ZHA's native backup download (`version`, `backup_time`, `network_info`, `node_info`)
 * and normalises it to Open Coordinator Backup v1 so zigbee-herdsman can restore it cleanly.
 */
function parseZhaZigpyFormat(obj: Record<string, unknown>, nowIso: string): ParseBackupResult {
  if (obj.version !== undefined && obj.version !== 1) {
    return { ok: false, detail: `Unsupported ZHA backup version: ${String(obj.version)}.` };
  }
  const networkInfo = obj.network_info as Record<string, unknown>;
  const nodeInfoRaw = obj.node_info;
  if (!nodeInfoRaw || typeof nodeInfoRaw !== 'object' || Array.isArray(nodeInfoRaw)) {
    return { ok: false, detail: 'Missing node_info section in ZHA backup.' };
  }
  const nodeInfo = nodeInfoRaw as Record<string, unknown>;
  if (typeof nodeInfo.ieee !== 'string') {
    return { ok: false, detail: 'Missing node_info.ieee in ZHA backup.' };
  }
  const coordinatorIeeeHex = stripHex(nodeInfo.ieee);
  if (!isExactHex(coordinatorIeeeHex, 16) || isBlankIeee(coordinatorIeeeHex)) {
    return { ok: false, detail: 'Invalid node_info.ieee in ZHA backup (expected 8-byte hex).' };
  }

  const pan = parsePanId(networkInfo.pan_id);
  if (!pan) {
    return { ok: false, detail: 'Invalid network_info.pan_id in ZHA backup.' };
  }

  if (typeof networkInfo.extended_pan_id !== 'string') {
    return { ok: false, detail: 'Missing network_info.extended_pan_id in ZHA backup.' };
  }
  const extendedPanHex = stripHex(networkInfo.extended_pan_id);
  if (!isExactHex(extendedPanHex, 16) || isBlankIeee(extendedPanHex)) {
    return { ok: false, detail: 'Invalid network_info.extended_pan_id in ZHA backup.' };
  }

  const channel = networkInfo.channel;
  if (typeof channel !== 'number' || !Number.isInteger(channel) || channel < 11 || channel > 26) {
    return { ok: false, detail: 'Invalid network_info.channel in ZHA backup (expected integer 11 to 26).' };
  }
  const channelMask = parseChannelMask(networkInfo.channel_mask, channel);

  const keyRaw = networkInfo.network_key;
  if (!keyRaw || typeof keyRaw !== 'object' || Array.isArray(keyRaw)) {
    return { ok: false, detail: 'Missing network_info.network_key in ZHA backup.' };
  }
  const keyObj = keyRaw as Record<string, unknown>;
  if (typeof keyObj.key !== 'string') {
    return { ok: false, detail: 'Missing network_info.network_key.key in ZHA backup.' };
  }
  const networkKeyHex = stripHex(keyObj.key);
  if (!isExactHex(networkKeyHex, 32)) {
    return {
      ok: false,
      detail: 'Invalid network_info.network_key.key in ZHA backup (expected 16-byte hex).',
    };
  }
  const seqNum =
    typeof keyObj.seq === 'number' && Number.isInteger(keyObj.seq) && keyObj.seq >= 0 && keyObj.seq <= 255
      ? keyObj.seq
      : 0;
  const frameCounter =
    typeof keyObj.tx_counter === 'number' && Number.isInteger(keyObj.tx_counter) && keyObj.tx_counter >= 0
      ? keyObj.tx_counter
      : 0;

  const securityLevel =
    typeof networkInfo.security_level === 'number' &&
    Number.isInteger(networkInfo.security_level) &&
    networkInfo.security_level >= 0 &&
    networkInfo.security_level <= 7
      ? networkInfo.security_level
      : 5;
  const nwkUpdateId =
    typeof networkInfo.nwk_update_id === 'number' &&
    Number.isInteger(networkInfo.nwk_update_id) &&
    networkInfo.nwk_update_id >= 0 &&
    networkInfo.nwk_update_id <= 255
      ? networkInfo.nwk_update_id
      : 0;

  // Collect children, network addresses, and link keys into unified backup device entries.
  const childSet = new Set<string>();
  if (networkInfo.children !== undefined) {
    if (!Array.isArray(networkInfo.children)) {
      return { ok: false, detail: 'network_info.children must be an array.' };
    }
    for (const rawChild of networkInfo.children) {
      if (typeof rawChild !== 'string') {
        return { ok: false, detail: 'Invalid entry in network_info.children.' };
      }
      const ieee = stripHex(rawChild);
      if (!isExactHex(ieee, 16)) {
        return { ok: false, detail: `Invalid IEEE address in network_info.children: ${rawChild}.` };
      }
      if (!isBlankIeee(ieee) && ieee !== coordinatorIeeeHex) childSet.add(ieee);
    }
  }

  const nwkByIeee = new Map<string, string | null>();
  if (networkInfo.nwk_addresses !== undefined) {
    if (
      !networkInfo.nwk_addresses ||
      typeof networkInfo.nwk_addresses !== 'object' ||
      Array.isArray(networkInfo.nwk_addresses)
    ) {
      return { ok: false, detail: 'network_info.nwk_addresses must be an object.' };
    }
    for (const [rawIeee, rawNwk] of Object.entries(networkInfo.nwk_addresses as Record<string, unknown>)) {
      const ieee = stripHex(rawIeee);
      if (!isExactHex(ieee, 16)) {
        return { ok: false, detail: `Invalid IEEE address in network_info.nwk_addresses: ${rawIeee}.` };
      }
      if (isBlankIeee(ieee) || ieee === coordinatorIeeeHex) continue;
      const nwk = parseNwkAddressHex(rawNwk);
      if (nwk === 'invalid') {
        return { ok: false, detail: `Invalid network address for ${rawIeee} in ZHA backup.` };
      }
      nwkByIeee.set(ieee, nwk);
    }
  }

  const linkKeyByIeee = new Map<string, NonNullable<OpenCoordinatorBackup['devices'][number]['link_key']>>();
  if (networkInfo.key_table !== undefined) {
    if (!Array.isArray(networkInfo.key_table)) {
      return { ok: false, detail: 'network_info.key_table must be an array.' };
    }
    for (let i = 0; i < networkInfo.key_table.length; i++) {
      const entry = networkInfo.key_table[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, detail: `Invalid key_table entry at index ${i}.` };
      }
      const rec = entry as Record<string, unknown>;
      const rawPartner = typeof rec.partner_ieee === 'string' ? rec.partner_ieee : null;
      if (!rawPartner) continue;
      const partnerIeee = stripHex(rawPartner);
      if (!isExactHex(partnerIeee, 16) || isBlankIeee(partnerIeee) || partnerIeee === coordinatorIeeeHex) {
        continue;
      }
      if (typeof rec.key !== 'string') {
        return { ok: false, detail: `Invalid key in key_table entry ${i}.` };
      }
      const keyHex = stripHex(rec.key);
      if (!isExactHex(keyHex, 32)) {
        return { ok: false, detail: `Invalid key length in key_table entry ${i}.` };
      }
      linkKeyByIeee.set(partnerIeee, {
        key: keyHex,
        tx_counter:
          typeof rec.tx_counter === 'number' && Number.isInteger(rec.tx_counter) && rec.tx_counter >= 0
            ? rec.tx_counter
            : 0,
        rx_counter:
          typeof rec.rx_counter === 'number' && Number.isInteger(rec.rx_counter) && rec.rx_counter >= 0
            ? rec.rx_counter
            : 0,
      });
    }
  }

  const allIees = new Set<string>([...nwkByIeee.keys(), ...childSet, ...linkKeyByIeee.keys()]);
  const devices: OpenCoordinatorBackup['devices'] = [];
  for (const ieee of allIees) {
    const linkKey = linkKeyByIeee.get(ieee);
    devices.push({
      ieee_address: ieee,
      nwk_address: nwkByIeee.get(ieee) ?? null,
      is_child: childSet.has(ieee),
      ...(linkKey ? { link_key: linkKey } : {}),
    });
  }

  const backupTime =
    typeof obj.backup_time === 'string' && obj.backup_time.trim()
      ? obj.backup_time.trim().slice(0, 64)
      : nowIso;
  const stackSpecific = extractStackSpecific(networkInfo.stack_specific);

  return finalizeParsedBackup('zha-zigpy', pan, {
    metadata: {
      format: 'zigpy/open-coordinator-backup',
      version: 1,
      source: 'zha-zigpy-backup',
      internal: { date: backupTime },
    },
    ...(stackSpecific ? { stack_specific: stackSpecific } : {}),
    coordinator_ieee: coordinatorIeeeHex,
    pan_id: pan.panHex,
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
}

function finalizeParsedBackup(
  sourceFormat: 'open-coordinator' | 'zha-zigpy',
  pan: { panId: number; panHex: string },
  candidate: unknown,
): ParseBackupResult {
  const normalized = openCoordinatorBackupSchema.safeParse(candidate);
  if (!normalized.success) {
    return {
      ok: false,
      detail: normalized.error.issues[0]?.message ?? 'Invalid coordinator backup structure.',
    };
  }
  const b = normalized.data;
  return {
    ok: true,
    sourceFormat,
    network: {
      panId: pan.panId,
      extendedPanId: b.extended_pan_id,
      channel: b.channel,
      networkKey: b.network_key.key,
    },
    backup: b,
    coordinatorIeee: `0x${b.coordinator_ieee}`,
  };
}

/**
 * Ensures adapter-specific backup fields expected by zigbee-herdsman are present without bumping frame counters:
 * - Z-Stack: `channel_mask` set to `[backup.channel]` so `ZnpAdapterManager` accepts the backup for `channelList: [channel]`.
 * - Ember: `metadata.internal.ezspVersion >= 12` and `stack_specific.ezsp.hashed_tclk` present.
 */
export function ensureAdapterBackupFields(
  backup: OpenCoordinatorBackup,
  adapter: ZigbeeAdapterKind,
): OpenCoordinatorBackup {
  if (adapter === 'zstack') {
    const maskMatches = backup.channel_mask.length === 1 && backup.channel_mask[0] === backup.channel;
    return maskMatches ? backup : { ...backup, channel_mask: [backup.channel] };
  }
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

/**
 * Prepares a newly imported coordinator backup for restoring onto `adapter`:
 * adds `+100 000` to `network_key.frame_counter` (preventing stale-counter rejections by paired devices)
 * and applies adapter-specific normalisation (Z-Stack `channel_mask: [channel]`, Ember `ezspVersion` + `hashed_tclk`).
 */
export function prepareBackupForAdapter(
  backup: OpenCoordinatorBackup,
  adapter: ZigbeeAdapterKind,
): OpenCoordinatorBackup {
  const bumpedFrameCounter = Math.min(
    MAX_UINT32_FRAME_COUNTER,
    backup.network_key.frame_counter + ZIGBEE_FRAME_COUNTER_MARGIN,
  );
  const withMargin: OpenCoordinatorBackup = {
    ...backup,
    network_key: {
      ...backup.network_key,
      frame_counter: bumpedFrameCounter,
    },
  };
  return ensureAdapterBackupFields(withMargin, adapter);
}

// ---------------------------------------------------------------------------------------------------------------
// Zigbee2MQTT `database.db` validation and zigbee-herdsman database seeding
// ---------------------------------------------------------------------------------------------------------------

export type ParseDatabaseResult =
  | { ok: true; normalizedJsonl: string; deviceCount: number }
  | { ok: false; detail: string };

/**
 * Validates a Zigbee2MQTT / zigbee-herdsman `database.db` JSONL file uploaded during a move.
 * Rejects empty or corrupted files so bad imports fail during setup rather than on startup.
 */
export function parseZigbee2MqttDatabase(rawText: string): ParseDatabaseResult {
  const lines = rawText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { ok: false, detail: 'database.db is empty.' };
  }

  const normalizedLines: string[] = [];
  const seenIds = new Set<number>();
  let deviceCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      return { ok: false, detail: `Line ${i + 1} of database.db is not valid JSON.` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, detail: `Line ${i + 1} of database.db must be a JSON object.` };
    }
    const entry = parsed as Record<string, unknown>;
    if (typeof entry.id !== 'number' || !Number.isInteger(entry.id) || entry.id < 1) {
      return { ok: false, detail: `Line ${i + 1} of database.db is missing a valid positive integer id.` };
    }
    if (seenIds.has(entry.id)) {
      return { ok: false, detail: `Duplicate id ${entry.id} in database.db.` };
    }
    seenIds.add(entry.id);

    if (typeof entry.type !== 'string' || !VALID_HERDSMAN_TYPES.has(entry.type)) {
      return {
        ok: false,
        detail: `Line ${i + 1} of database.db has unknown type '${String(entry.type ?? '')}'.`,
      };
    }
    if (entry.type !== 'Group') {
      if (typeof entry.ieeeAddr !== 'string' || !/^0x[0-9a-fA-F]{16}$/.test(entry.ieeeAddr)) {
        return { ok: false, detail: `Line ${i + 1} of database.db has an invalid ieeeAddr.` };
      }
      if (
        typeof entry.nwkAddr !== 'number' ||
        !Number.isInteger(entry.nwkAddr) ||
        entry.nwkAddr < 0 ||
        entry.nwkAddr > 0xffff
      ) {
        return { ok: false, detail: `Line ${i + 1} of database.db has an invalid nwkAddr.` };
      }
      if (entry.type !== 'Coordinator') deviceCount += 1;
    }
    normalizedLines.push(JSON.stringify(entry));
  }

  return { ok: true, normalizedJsonl: normalizedLines.join('\n'), deviceCount };
}

/**
 * Writes an imported Zigbee2MQTT `database.db` (if present and no `database.db` exists yet) and seeds any
 * devices from `backup.devices` that are not yet in `database.db` using zigbee-herdsman's exact JSONL entry format
 * (`interviewState: 'PENDING'`, `interviewCompleted: false`), so moved networks bring all paired devices.
 */
export function seedHerdsmanDatabase(
  databasePath: string,
  options: { importedDatabase?: string; backup?: OpenCoordinatorBackup },
): number {
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });

  let dirty = false;
  if (options.importedDatabase && !existsSync(databasePath)) {
    writeFileAtomic0600(databasePath, options.importedDatabase);
  }

  const backup = options.backup;
  if (!backup || backup.devices.length === 0) return 0;

  const existingEntries: Record<string, unknown>[] = [];
  const knownIees = new Set<string>();
  let maxId = 0;

  if (existsSync(databasePath)) {
    const raw = readFileSync(databasePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.id === 'number' && Number.isFinite(parsed.id)) {
          existingEntries.push(parsed);
          if (parsed.id > maxId) maxId = parsed.id;
          if (typeof parsed.ieeeAddr === 'string') {
            knownIees.add(normalizeIeeeAddr(parsed.ieeeAddr));
          }
        }
      } catch {
        // Ignore malformed lines; herdsman does the same on open.
      }
    }
  }

  const coordinatorIeee = normalizeIeeeAddr(backup.coordinator_ieee);
  let seeded = 0;

  for (const dev of backup.devices) {
    const ieee = normalizeIeeeAddr(dev.ieee_address);
    if (ieee === coordinatorIeee || knownIees.has(ieee)) continue;
    if (!dev.nwk_address) continue;
    const nwkAddr = Number.parseInt(dev.nwk_address, 16);
    if (!Number.isInteger(nwkAddr) || nwkAddr <= 0 || nwkAddr > 0xfff7) continue;

    maxId += 1;
    knownIees.add(ieee);
    existingEntries.push({
      id: maxId,
      type: dev.is_child ? 'EndDevice' : 'Unknown',
      ieeeAddr: ieee,
      nwkAddr,
      epList: [],
      endpoints: {},
      interviewCompleted: false,
      interviewState: 'PENDING',
      meta: {},
    });
    seeded += 1;
    dirty = true;
  }

  if (dirty) {
    const content = existingEntries.map((entry) => JSON.stringify(entry)).join('\n');
    writeFileAtomic0600(databasePath, content);
  }
  return seeded;
}

function writeFileAtomic0600(filePath: string, content: string): void {
  const tmpPath = `${filePath}.whombat.tmp`;
  writeFileSync(tmpPath, content, { mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // Best-effort on filesystems without POSIX modes.
  }
  renameSync(tmpPath, filePath);
}
