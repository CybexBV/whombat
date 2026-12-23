/**
 * Which connector a found device belongs to, and how sure that is.
 *
 * From Home API 2.62 the Home box says so itself (`family`, `fit`) and nothing here guesses. An older box only names a
 * brand, and named brands otherwise than the apps once thought: it offered a Victron GX, a Marantz receiver and ESPHome
 * devices to an assistant to learn, and said there was nothing to read on a UniFi recorder. For those boxes this maps
 * what they send. A device with a connector is never offered to learn.
 *
 *   connectorFit(item, { major: 2, minor: 61 })   // { family: 'c-victron', fit: 'is' } or null
 */
import {
  type DiscoveredDevice,
  type DiscoveryFit,
  HOME_BRING_MINOR,
  type HomeApiVersion,
  type Maker,
} from '@whombat/home-api/v2';

export interface ConnectorFit {
  /** A family id of the connector directory, which this box may not have yet. */
  family: string;
  /** `is`: it said so itself. `maybe`: the same maker, so an app asks and never says it is one. */
  fit: DiscoveryFit;
}

const BY_MAKER: Readonly<Record<Exclude<Maker, 'connector'>, string>> = {
  knx: 'c-knx',
  shelly: 'c-shelly',
  victron: 'c-victron',
  menerga: 'c-menerga',
  charger: 'c-victron-charger',
  zigbee: 'c-zigbee',
  hue: 'c-philips-hue',
  matter: 'c-matter',
  homewizard: 'c-homewizard',
  p1: 'c-p1',
};

/** Brands of older boxes that name one connector. A brand of a maker Home reads itself comes with that maker. */
const BY_BRAND: Readonly<Record<string, string>> = {
  'victron-gx': 'c-victron',
  'victron-evcs': 'c-victron-charger',
  'unifi-protect': 'c-unifi-protect',
  frigate: 'c-frigate',
  onvif: 'c-onvif',
  heos: 'c-heos',
  denonavr: 'c-av-receiver',
  'av-receiver': 'c-av-receiver',
  pjlink: 'c-pjlink',
  mqtt: 'mqtt',
  esphome: 'esphome',
  'motion-blinds': 'c-motion-blinds',
  solaredge: 'c-solaredge',
  wled: 'c-wled',
};

/** What only the maker of a network card says. A gateway of the same maker answers the same way. */
const BY_CARD: readonly { family: string; name: RegExp; card?: RegExp }[] = [
  { family: 'c-unifi-protect', name: /\bubiquiti\b/i },
  { family: 'c-solaredge', name: /\bsolaredge\b/i, card: /^(?:002702|84d6c5)/ },
  { family: 'c-orcon', name: /\bairios\b/i, card: /^58f387/ },
];

function byCard({ via, brand, name, model, hardwareId }: DiscoveredDevice): string | null {
  if (via !== 'dhcp') return null;
  const mac = (hardwareId ?? '').replace(/[:-]/g, '').toLowerCase();
  const card = BY_CARD.find((c) => c.name.test(model ?? '') || c.name.test(name) || c.card?.test(mac));
  if (card) return card.family;
  // A heat pump has no register that names it. Its name on the network is all there is.
  return brand === 'network' && /^nibe/i.test(name) ? 'c-nibe-s-series' : null;
}

/**
 * What a `maybe` says it is, by the model UniFi gives its things. `camera`: it has a recorder somewhere, and that is what
 * Home connects to, never the camera. `other`: an access point or a switch, which has nothing to do with it. `may`: a
 * console or a gateway, or one that doesn't say, and any of those may run what the connector reads.
 */
export function likelyKind(
  family: string,
  { model }: Pick<DiscoveredDevice, 'model'>,
): 'may' | 'camera' | 'other' {
  if (family !== 'c-unifi-protect' || !model) return 'may';
  if (/^UVC\b|^(?:G[3-9]|AI)[\s-]|\bdoorbell\b/i.test(model)) return 'camera';
  // An access point says `UFP-UAP-B` when it also listens to Protect's sensors.
  return /^(?:U[67]|UAP|UFP|USW|USP|US[\s-]|UBB|UDB|UACC|E7)/i.test(model) ? 'other' : 'may';
}

export function connectorFit(item: DiscoveredDevice, api: HomeApiVersion): ConnectorFit | null {
  if (item.category === 'home_assistant') return null;
  if (api.major > 2 || (api.major === 2 && api.minor >= HOME_BRING_MINOR))
    return item.family ? { family: item.family, fit: item.fit ?? 'is' } : null;
  const { maker, brand, model, via } = item;
  if (maker && maker !== 'connector') return { family: BY_MAKER[maker], fit: 'is' };
  // UniFi's own announcement comes from its gateways too, and says nothing about cameras.
  if (brand === 'unifi' || brand === 'ubiquiti') return { family: 'c-unifi-protect', fit: 'maybe' };
  // Denon's speakers announce themselves exactly as its receivers do. Only the model tells them apart.
  if (brand === 'denonavr' && /^(?:heos\b|denon home\b)/i.test(model ?? ''))
    return { family: 'c-heos', fit: 'is' };
  if (Object.hasOwn(BY_BRAND, brand)) {
    const family = BY_BRAND[brand] as string;
    // An inverter that only joined the network was known by its card, not by anything it said.
    return { family, fit: brand === 'solaredge' && via === 'dhcp' ? 'maybe' : 'is' };
  }
  const card = byCard(item);
  return card ? { family: card, fit: 'maybe' } : null;
}
