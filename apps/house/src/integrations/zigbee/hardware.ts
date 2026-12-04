// USB and mDNS hardware discovery and adapter classification for Zigbee coordinators.
// Covers Silicon Labs EmberZNet (Sonoff ZBDongle-E, SkyConnect/Connect ZBT-1/ZBT-2, SLZB-06M/07),
// Texas Instruments Z-Stack (Sonoff ZBDongle-P, SLZB-06/P7/P10, TubesZB, ZigStar, Electrolama zzh),
// and dresden elektronik deCONZ (ConBee II / III).
import type { HouseNativeFound } from '@whombat/core';
import type { IntegrationContext, MdnsService, SerialDeviceInfo } from '../integration.js';
import type { ZigbeeAdapterKind } from './types.js';

/** mDNS service types announced by common Ethernet/PoE Zigbee coordinators. */
export const ZIGBEE_MDNS_SERVICES: readonly string[] = [
  '_slzb-06._tcp',
  '_zigstar_gw._tcp',
  '_uzg-01._tcp',
  '_xzg._tcp',
  '_czc._tcp',
  '_tube_zb_gw._tcp',
  '_zigbee-coordinator._tcp',
];

/** Default outbound TCP ports used by network Zigbee coordinators and ser2net bridges. */
export const ZIGBEE_HOME_PORTS: readonly number[] = [6638, 20108, 8888];

export const ZIGBEE_DEFAULT_TCP_PORT = 6638;
const MDNS_DISCOVERY_WAIT_MS = 1500;

export interface SerialAdapterMatch {
  adapter: ZigbeeAdapterKind | null;
  baudRate: number;
  flowControl: boolean;
  label: string;
}

interface UsbFingerprintRule {
  vendorId: string;
  productId: string;
  /** Optional case-insensitive regex tested against combined path + manufacturer + product text. */
  match?: RegExp;
  /** Optional case-insensitive exclusion regex. */
  exclude?: RegExp;
  adapter: ZigbeeAdapterKind;
  baudRate: number;
  flowControl: boolean;
  label: string;
}

const USB_FINGERPRINT_RULES: readonly UsbFingerprintRule[] = [
  // dresden elektronik ConBee II (native USB CDC) & ConBee III (FTDI FT232R)
  {
    vendorId: '1cf1',
    productId: '0030',
    adapter: 'deconz',
    baudRate: 115200,
    flowControl: false,
    label: 'ConBee II',
  },
  {
    vendorId: '0403',
    productId: '6015',
    match: /conbee|dresden/i,
    adapter: 'deconz',
    baudRate: 115200,
    flowControl: false,
    label: 'ConBee III',
  },
  // Home Assistant SkyConnect / Connect ZBT-1 / Connect ZBT-2 (Silicon Labs EmberZNet)
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /skyconnect|zbt-1|nabu[_ ]casa/i,
    adapter: 'ember',
    baudRate: 115200,
    flowControl: true,
    label: 'Home Assistant Connect ZBT-1 / SkyConnect',
  },
  {
    vendorId: '303a',
    productId: '4001',
    match: /zbt-2|nabu[_ ]casa/i,
    adapter: 'ember',
    baudRate: 460800,
    flowControl: true,
    label: 'Home Assistant Connect ZBT-2',
  },
  {
    vendorId: '303a',
    productId: '831a',
    match: /zbt-2|nabu[_ ]casa/i,
    adapter: 'ember',
    baudRate: 460800,
    flowControl: true,
    label: 'Home Assistant Connect ZBT-2',
  },
  // Sonoff ZBDongle-E (CH9102F and CP2102N V2 variants) & MG21/MG24 Ember sticks
  {
    vendorId: '1a86',
    productId: '55d4',
    match: /sonoff|itead|zbdongle-e/i,
    adapter: 'ember',
    baudRate: 115200,
    flowControl: false,
    label: 'SONOFF Zigbee 3.0 USB Dongle Plus-E',
  },
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /sonoff.*(plus[_ ]v2|zbdongle-e|mg21|mg24|dongle[_ ]max)/i,
    exclude: /cc2674/i,
    adapter: 'ember',
    baudRate: 115200,
    flowControl: false,
    label: 'SONOFF Zigbee 3.0 USB Dongle Plus-E',
  },
  // SMLIGHT Ember USB sticks
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /slzb-06m/i,
    adapter: 'ember',
    baudRate: 115200,
    flowControl: false,
    label: 'SMLIGHT SLZB-06M',
  },
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /slzb-07(?!p)/i,
    adapter: 'ember',
    baudRate: 115200,
    flowControl: true,
    label: 'SMLIGHT SLZB-07',
  },
  // Texas Instruments Z-Stack sticks: Sonoff ZBDongle-P, SMLIGHT P7/P10, Electrolama zzh, slae.sh, TI native
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /sonoff.*(plus|cc2674p10|zbdongle-p)/i,
    exclude: /plus[_ ]v2|zbdongle-e|mg21|mg24/i,
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'SONOFF Zigbee 3.0 USB Dongle Plus-P',
  },
  {
    vendorId: '303a',
    productId: '4001',
    match: /sonoff.*cc2674p10/i,
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'SONOFF Dongle-MP10',
  },
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /slzb-(06p7|06p10|07p7)/i,
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'SMLIGHT SLZB Z-Stack',
  },
  {
    vendorId: '0403',
    productId: '6015',
    match: /electrolama|zzh/i,
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'Electrolama zzh!',
  },
  {
    vendorId: '10c4',
    productId: 'ea60',
    match: /slae\.sh|cc2652|tubeszb/i,
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'TI CC2652 Z-Stack coordinator',
  },
  {
    vendorId: '1a86',
    productId: '7523',
    match: /tubeszb|zigstar/i,
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'TI Z-Stack coordinator',
  },
  {
    vendorId: '0451',
    productId: '16c8',
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'TI CC2538 coordinator',
  },
  {
    vendorId: '0451',
    productId: '16a8',
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'TI CC2531 coordinator',
  },
  {
    vendorId: '0451',
    productId: 'bef3',
    adapter: 'zstack',
    baudRate: 115200,
    flowControl: false,
    label: 'TI LaunchPad coordinator',
  },
];

/** Common USB-to-UART bridge chips used by Zigbee dongles whose adapter family cannot be told from VID/PID alone. */
const GENERIC_ZIGBEE_BRIDGE_VID_PIDS = new Set([
  '10c4:ea60', // Silicon Labs CP2102N
  '1a86:55d4', // WCH CH9102F
  '1a86:7523', // WCH CH340
  '0403:6015', // FTDI FT231X / FT232R
  '0403:6001', // FTDI FT232R
]);

export function defaultSerialOptionsFor(adapter: ZigbeeAdapterKind): {
  baudRate: number;
  flowControl: boolean;
} {
  switch (adapter) {
    case 'ember':
      return { baudRate: 115200, flowControl: false };
    case 'zstack':
      return { baudRate: 115200, flowControl: false };
    case 'deconz':
      return { baudRate: 115200, flowControl: false };
  }
}

/** Identifies the Zigbee adapter family and serial settings for a USB device when unambiguous. */
export function classifySerialDevice(device: SerialDeviceInfo): SerialAdapterMatch | null {
  const vid = device.vendorId?.trim().toLowerCase() ?? '';
  const pid = device.productId?.trim().toLowerCase() ?? '';
  if (!vid || !pid) return null;

  const combined = [device.path, device.manufacturer ?? '', device.product ?? ''].join(' ');
  for (const rule of USB_FINGERPRINT_RULES) {
    if (rule.vendorId !== vid || rule.productId !== pid) continue;
    if (rule.match && !rule.match.test(combined)) continue;
    if (rule.exclude?.test(combined)) continue;
    return {
      adapter: rule.adapter,
      baudRate: rule.baudRate,
      flowControl: rule.flowControl,
      label: device.product?.trim() || rule.label,
    };
  }

  if (GENERIC_ZIGBEE_BRIDGE_VID_PIDS.has(`${vid}:${pid}`)) {
    const label = [device.manufacturer?.trim(), device.product?.trim()].filter(Boolean).join(' ');
    return {
      adapter: null,
      baudRate: 115200,
      flowControl: false,
      label: label || `USB serial adapter (${vid}:${pid})`,
    };
  }

  return null;
}

/** Extracts the Zigbee adapter family from an mDNS TXT record (`radio_type`) or well-known model name. */
export function classifyMdnsCoordinator(
  serviceType: string,
  service: MdnsService,
): { adapter: ZigbeeAdapterKind | null; model: string | null } {
  const txt = Object.fromEntries(
    Object.entries(service.txt ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]),
  );
  const radioType = (txt.radio_type ?? txt.radiotype ?? txt.stack ?? '').toLowerCase();
  const model = txt.model || txt.board || txt.name || null;

  if (radioType) {
    if (['znp', 'zstack', 'z-stack', 'ti', 'cc2652', 'cc1352', 'cc2674'].some((t) => radioType.includes(t))) {
      return { adapter: 'zstack', model };
    }
    if (['ezsp', 'ember', 'efr32', 'mg21', 'mg24', 'silabs'].some((t) => radioType.includes(t))) {
      return { adapter: 'ember', model };
    }
    if (['deconz', 'conbee', 'raspbee'].some((t) => radioType.includes(t))) {
      return { adapter: 'deconz', model };
    }
  }

  const hint = `${serviceType} ${service.name} ${service.host} ${model ?? ''}`.toLowerCase();
  if (/slzb-06m|slzb-07(?!p)|efr32|mg21|mg24|ezsp|ember/.test(hint)) {
    return { adapter: 'ember', model: model ?? service.name };
  }
  if (/slzb-06p\d+|slzb-07p\d+|cc2652|cc1352|cc2674|znp|zstack/.test(hint)) {
    return { adapter: 'zstack', model: model ?? service.name };
  }
  if (/conbee|deconz/.test(hint)) {
    return { adapter: 'deconz', model: model ?? service.name };
  }

  return { adapter: null, model };
}

/** Stable discovery key for a USB stick. */
export function usbFoundKey(device: SerialDeviceInfo): string {
  const base = device.serialNumber?.trim()
    ? `usb:${(device.vendorId ?? '0000').toLowerCase()}:${(device.productId ?? '0000').toLowerCase()}:${device.serialNumber.trim()}`
    : `usb:${device.path}`;
  return base.slice(0, 200);
}

/** Stable discovery key for an mDNS network coordinator. */
export function mdnsFoundKey(service: MdnsService): string {
  return (
    mdnsOwnIdKey(service) ??
    `net:${(service.name || `${service.host}:${service.port}`).toLowerCase()}`.slice(0, 200)
  );
}

/**
 * The discovery key made from the coordinator's own id in its mDNS data (`mac`, `serial` or `id`), or null when it
 * announces none: unlike its name or host name, that id goes with the device itself.
 */
export function mdnsOwnIdKey(service: MdnsService): string | null {
  const txt = Object.fromEntries(
    Object.entries(service.txt ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]),
  );
  const ownId = txt.mac || txt.serial || txt.id;
  return ownId ? `net:${ownId.toLowerCase()}`.slice(0, 200) : null;
}

/** Picks an IPv4 address from mDNS addresses when available, falling back to first address or hostname. */
export function preferredMdnsHost(service: MdnsService): string | null {
  const ipv4 = service.addresses.find((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a));
  if (ipv4) return ipv4;
  if (service.addresses[0]) return service.addresses[0];
  const host = service.host.replace(/\.$/, '').trim();
  return host || null;
}

/** An mDNS host name as compared and stored: lower case, without the trailing dot. */
export function normalizeMdnsHostname(host: string): string {
  return host.trim().replace(/\.$/, '').toLowerCase();
}

/** Encodes detected adapter hint in `HouseNativeFound.model` cleanly while staying human-readable. */
function formatFoundModel(label: string | null, adapter: ZigbeeAdapterKind | null): string | null {
  if (label && adapter) return `${label} (${adapter})`.slice(0, 120);
  if (label) return label.slice(0, 120);
  if (adapter) return adapter;
  return null;
}

/** Extracts an unambiguous adapter hint encoded in `HouseNativeFound.model` when present. */
export function adapterHintFromModel(model: string | null): ZigbeeAdapterKind | null {
  if (!model) return null;
  const match = /\((ember|zstack|deconz)\)\s*$/i.exec(model.trim());
  if (match?.[1]) return match[1].toLowerCase() as ZigbeeAdapterKind;
  const lower = model.trim().toLowerCase();
  if (lower === 'ember' || lower === 'zstack' || lower === 'deconz') return lower;
  return null;
}

/** Discovers both local USB Zigbee sticks (via `ctx.serialDevices`) and network coordinators (via `ctx.mdns`). */
export async function discoverZigbeeCoordinators(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  const found = new Map<string, HouseNativeFound>();

  if (ctx.serialDevices) {
    try {
      const devices = await ctx.serialDevices();
      for (const dev of devices) {
        if (ctx.signal.aborted) break;
        const match = classifySerialDevice(dev);
        if (!match) continue;
        const key = usbFoundKey(dev);
        if (found.has(key)) continue;
        found.set(key, {
          integration: 'zigbee',
          key,
          name: match.label.slice(0, 120),
          model: formatFoundModel(match.label, match.adapter),
          host: null,
          port: null,
          alreadySetUp: false,
        });
      }
    } catch (err) {
      ctx.log.warn('Zigbee USB stick discovery failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const mdnsResults = await Promise.allSettled(
    ZIGBEE_MDNS_SERVICES.map(async (serviceType) => ({
      serviceType,
      services: ctx.signal.aborted ? [] : await ctx.mdns(serviceType, MDNS_DISCOVERY_WAIT_MS),
    })),
  );

  for (const res of mdnsResults) {
    if (res.status !== 'fulfilled') continue;
    const { serviceType, services } = res.value;
    for (const service of services) {
      const host = preferredMdnsHost(service);
      if (!host) continue;
      const port =
        Number.isInteger(service.port) && service.port >= 1 && service.port <= 65535
          ? service.port
          : ZIGBEE_DEFAULT_TCP_PORT;
      const key = mdnsFoundKey(service);
      if (found.has(key)) continue;
      const { adapter, model } = classifyMdnsCoordinator(serviceType, service);
      const name = (service.name || model || host).trim().slice(0, 120);
      found.set(key, {
        integration: 'zigbee',
        key,
        name,
        model: formatFoundModel(model, adapter),
        host,
        port,
        alreadySetUp: false,
      });
    }
  }

  return [...found.values()];
}
