/**
 * The devices whose firmware Whombat can compare with CVE records (docs/decisions/security-watch.md): one entry per
 * exact model, with how the device says its model and how its maker names that one model in the records. The names in
 * records come from the public CVE list, the models from Ubiquiti's own list of its products
 * (static.ui.com/fingerprint/ui/public.json). A record that names only a family (“Dream Machines”, “UniFi Access
 * Points”) isn't here: it doesn't say which models are meant, so nothing is matched from it. Pure.
 */

interface DeviceModel {
  /** After `unifi-device:`. Kept in findings: never change one. */
  id: string;
  name: string;
  /** How the device says its model: its product code, its short name and its internal code. */
  models: readonly string[];
  /** How records name exactly this model. */
  products: readonly string[];
}

const PREFIX = 'unifi-device:';
const VENDORS: ReadonlySet<string> = new Set(['ubiquiti inc', 'ubiquiti']);

const DEVICES: readonly DeviceModel[] = [
  { id: 'udm', name: 'UniFi Dream Machine', models: ['UDM'], products: ['UDM'] },
  { id: 'udm-pro', name: 'UniFi Dream Machine Pro', models: ['UDM-Pro'], products: ['UDM-Pro'] },
  {
    id: 'udm-se',
    name: 'UniFi Dream Machine Special Edition',
    models: ['UDM-SE', 'UDM-Pro-SE'],
    products: ['UDM-SE'],
  },
  {
    id: 'udm-pro-max',
    name: 'UniFi Dream Machine Pro Max',
    models: ['UDM-Pro-Max'],
    products: ['UDM-Pro-Max'],
  },
  {
    id: 'udm-beast',
    name: 'UniFi Dream Machine Beast',
    models: ['UDM-Beast', 'UDMEA4C'],
    products: ['UDM-Beast'],
  },
  { id: 'udw', name: 'UniFi Dream Wall', models: ['UDW'], products: ['UDW', 'Dream Wall'] },
  { id: 'udr', name: 'UniFi Dream Router', models: ['UDR'], products: ['UDR'] },
  { id: 'udr7', name: 'UniFi Dream Router 7', models: ['UDR7', 'UDMA67A'], products: ['UDR7'] },
  {
    id: 'udr-5g-max',
    name: 'UniFi Dream Router 5G Max',
    models: ['UDR-5G-Max', 'UDR-5G', 'UDMA6B9'],
    products: ['UDR-5G', 'UDR-5G-Max'],
  },
  {
    id: 'ucg-ultra',
    name: 'UniFi Cloud Gateway Ultra',
    models: ['UCG-Ultra', 'UDRULT'],
    products: ['UCG-Ultra'],
  },
  { id: 'ucg-max', name: 'UniFi Cloud Gateway Max', models: ['UCG-Max'], products: ['UCG-Max'] },
  {
    id: 'ucg-fiber',
    name: 'UniFi Cloud Gateway Fiber',
    models: ['UCG-Fiber', 'UDMA6A8'],
    products: ['UCG-Fiber'],
  },
  {
    id: 'ucg-industrial',
    name: 'UniFi Cloud Gateway Industrial',
    models: ['UCG-Industrial', 'UDMA6AD'],
    products: ['UCG-Industrial'],
  },
  {
    // The same device under the name it had before “Enterprise Firewall”. Records' plural “Enterprise Firewalls” is a
    // family.
    id: 'efg',
    name: 'UniFi Enterprise Fortress Gateway',
    models: ['EFG', 'UDMENT'],
    products: ['EFG', 'Enterprise Fortress Gateway'],
  },
  {
    id: 'ef-core',
    name: 'UniFi Enterprise Firewall Core',
    models: ['EF-Core', 'EFG-Core', 'UDMEA4B'],
    products: ['EF-Core', 'Enterprise Firewall Core'],
  },
  {
    // “UniFi Express” is only in CVE-2024-22054, which is about its mesh mode alone: what is read here can't tell that.
    id: 'ux',
    name: 'UniFi Express',
    models: ['UX', 'Express'],
    products: ['UX', 'Express'],
  },
  {
    id: 'ux7',
    name: 'UniFi Express 7',
    models: ['UX7', 'Express 7', 'UDMA69B'],
    products: ['UX7', 'Express 7'],
  },
  {
    id: 'u6-plus',
    name: 'UniFi U6+',
    models: ['U6+', 'UAPL6'],
    products: ['U6+', 'UniFi U6+ Access Point'],
  },
  { id: 'ubb', name: 'UniFi Building Bridge', models: ['UBB'], products: ['UBB'] },
  { id: 'ubb-xg', name: 'UniFi Building Bridge XG', models: ['UBB-XG'], products: ['UBB-XG'] },
  {
    // Not “UDB”: Ubiquiti uses it for this one and for the plain Device Bridge.
    id: 'udb-pro',
    name: 'UniFi Device Bridge Pro',
    models: ['UDB-Pro'],
    products: ['UDB-Pro', 'UDB-Pro/UDB-Pro-Sector'],
  },
  {
    id: 'udb-pro-sector',
    name: 'UniFi Device Bridge Pro Sector',
    models: ['UDB-Pro-Sector', 'UDB-Sector', 'UDBE802'],
    products: ['UDB-Pro-Sector', 'UDB-Pro/UDB-Pro-Sector'],
  },
];

/** A model in one spelling: “UDM Pro”, “UDM-Pro” and “UDMPRO” are one. The + stays: the U6+ isn't a U6. */
const compact = (text: string) => text.toUpperCase().replace(/[\s-]+/g, '');

const byModel = new Map<string, string>();
const byProduct = new Map<string, string[]>();
const names = new Map<string, string>();
for (const d of DEVICES) {
  const key = `${PREFIX}${d.id}`;
  names.set(key, d.name);
  // The integration can give the complete model name instead of a short product code.
  for (const m of [...d.models, d.name, d.name.replace(/^UniFi /, '')]) byModel.set(compact(m), key);
  for (const p of d.products) byProduct.set(compact(p), [...(byProduct.get(compact(p)) ?? []), key]);
}

/** The key of a UniFi device's findings by the model UniFi says it is, or null when records don't name that model. */
export function firmwareKey(model: string): string | null {
  return byModel.get(compact(model)) ?? null;
}

/** The devices a record's `affected` entry names by their exact model. */
export function firmwareKeysOf(entry: { vendor?: string; product?: string }): string[] {
  const vendor = (entry.vendor ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return VENDORS.has(vendor) ? [...(byProduct.get(compact(entry.product ?? '')) ?? [])] : [];
}

/** The device of a key as people name it, or null when the key isn't a device's. */
export function firmwareName(key: string): string | null {
  return names.get(key) ?? null;
}
