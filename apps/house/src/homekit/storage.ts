// Injected HAP storage adapter and bridge identity helpers.
// Routes hap-nodejs's AccessoryInfo, IdentifierCache and ControllerStorage persistence into the
// caller's sealed `HomeKitStorage` keyed by normalized bridge MAC so node-persist never touches disk.
import { randomBytes, randomInt } from 'node:crypto';
import { type Categories, HAPStorage } from 'hap-nodejs';
import { z } from 'zod';
import { HAP_CATEGORIES, type HomeKitIdentity, type HomeKitStorage } from './types.js';

export const STORAGE_KEYS = {
  identity: 'identity',
  accessoryInfo: 'accessoryInfo',
  identifierCache: 'identifierCache',
  controllerStorage: 'controllerStorage',
} as const;

const HAP_PERSIST_KEY_RE = /^(AccessoryInfo|IdentifierCache|ControllerStorage)\.([0-9A-Fa-f]{12})\.json$/;

const HAP_PREFIX_TO_LOGICAL_KEY: Readonly<Record<string, string>> = {
  AccessoryInfo: STORAGE_KEYS.accessoryInfo,
  IdentifierCache: STORAGE_KEYS.identifierCache,
  ControllerStorage: STORAGE_KEYS.controllerStorage,
};

/** Apple HAP specification forbidden setup codes (repeating digits and trivial sequences). */
const FORBIDDEN_PINCODES: ReadonlySet<string> = new Set([
  '000-00-000',
  '111-11-111',
  '222-22-222',
  '333-33-333',
  '444-44-444',
  '555-55-555',
  '666-66-666',
  '777-77-777',
  '888-88-888',
  '999-99-999',
  '123-45-678',
  '876-54-321',
]);

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const PINCODE_RE = /^\d{3}-\d{2}-\d{3}$/;
const SETUP_ID_RE = /^[0-9A-Z]{4}$/;
const SETUP_ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const HomeKitIdentitySchema = z.object({
  username: z.string().regex(MAC_RE),
  pincode: z.string().refine(isValidPincode),
  setupId: z.string().regex(SETUP_ID_RE),
});

interface HapLocalStoreShim {
  getItem(key: string): unknown;
  setItemSync(key: string, value: unknown): void;
  removeItemSync(key: string): void;
}

const storageByMacHex = new Map<string, HomeKitStorage>();
let routerInstalled = false;

/** Normalizes a HAP MAC username (`AA:BB:CC:DD:EE:FF`) to 12 uppercase hex characters. */
export function normalizeMacHex(username: string): string {
  return username.replaceAll(':', '').replaceAll('-', '').toUpperCase();
}

function resolveRoute(hapKey: string): { store: HomeKitStorage; logicalKey: string } | null {
  const match = HAP_PERSIST_KEY_RE.exec(hapKey);
  if (!match) return null;
  const prefix = match[1];
  const macHex = match[2]?.toUpperCase();
  if (!prefix || !macHex) return null;
  const logicalKey = HAP_PREFIX_TO_LOGICAL_KEY[prefix];
  const store = storageByMacHex.get(macHex);
  if (!logicalKey || !store) return null;
  return { store, logicalKey };
}

const hapRouterShim: HapLocalStoreShim = {
  getItem(key: string): unknown {
    const route = resolveRoute(key);
    if (!route) return undefined;
    const raw = route.store.get(route.logicalKey);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  },
  setItemSync(key: string, value: unknown): void {
    const route = resolveRoute(key);
    if (!route) return;
    route.store.set(route.logicalKey, JSON.stringify(value));
  },
  removeItemSync(key: string): void {
    const route = resolveRoute(key);
    if (!route) return;
    route.store.delete(route.logicalKey);
  },
};

/**
 * Installs Whombat's MAC-routed storage shim on `HAPStorage` so `hap-nodejs` never initializes
 * `node-persist` or creates files on disk. Idempotent and safe to call repeatedly.
 */
export function installHapStorageRouter(): void {
  const hapStorageClass = HAPStorage as unknown as {
    INSTANCE: { localStore?: HapLocalStoreShim };
  };
  if (hapStorageClass.INSTANCE.localStore !== hapRouterShim) {
    hapStorageClass.INSTANCE.localStore = hapRouterShim;
  }
  routerInstalled = true;
}

/** Registers a bridge's MAC username against its injected `HomeKitStorage`. */
export function registerBridgeStorage(username: string, storage: HomeKitStorage): void {
  installHapStorageRouter();
  storageByMacHex.set(normalizeMacHex(username), storage);
}

/** Unregisters a bridge's MAC username when that specific storage owns it. */
export function unregisterBridgeStorage(username: string, storage: HomeKitStorage): void {
  const key = normalizeMacHex(username);
  if (storageByMacHex.get(key) === storage) {
    storageByMacHex.delete(key);
  }
}

/** True once the in-process HAPStorage shim has been installed. */
export function isHapStorageRouterInstalled(): boolean {
  return routerInstalled;
}

/** True when `pincode` matches `XXX-XX-XXX` and is not one of Apple's forbidden weak codes. */
export function isValidPincode(pincode: string): boolean {
  return PINCODE_RE.test(pincode) && !FORBIDDEN_PINCODES.has(pincode);
}

/** Generates a random locally administered unicast MAC address (`02` bit set, multicast bit clear). */
export function generateMacAddress(): string {
  const bytes = randomBytes(6);
  bytes[0] = ((bytes[0] ?? 0) | 0x02) & 0xfe;
  return [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

/** Generates a random valid 8-digit HAP setup code (`XXX-XX-XXX`). */
export function generatePincode(): string {
  for (;;) {
    const digits = randomInt(0, 100_000_000).toString().padStart(8, '0');
    const formatted = `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5, 8)}`;
    if (isValidPincode(formatted)) return formatted;
  }
}

/** Generates a random 4-character uppercase alphanumeric HAP setup id. */
export function generateSetupId(): string {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += SETUP_ID_ALPHABET[randomInt(0, SETUP_ID_ALPHABET.length)] ?? '0';
  }
  return out;
}

/**
 * Computes the standard Apple HomeKit QR setup payload (`X-HM://<9-char-base36><4-char-setupId>`).
 * Uses IP transport (`1 << 28`) and defaults to the Bridge category (`2`).
 */
export function computeSetupUri(
  pincode: string,
  setupId: string,
  category: Categories = HAP_CATEGORIES.BRIDGE,
): string {
  if (!isValidPincode(pincode)) {
    throw new Error(`Invalid HomeKit setup code: ${pincode}`);
  }
  const normalizedSetupId = setupId.toUpperCase();
  if (!SETUP_ID_RE.test(normalizedSetupId)) {
    throw new Error(`Invalid HomeKit setup id: ${setupId}`);
  }
  const pinDigits = Number.parseInt(pincode.replaceAll('-', ''), 10);
  // 46-bit HAP payload: category in bits 31..38, IP transport flag in bit 28, setup code in bits 0..26.
  const payload = (BigInt(category) << 31n) | (1n << 28n) | BigInt(pinDigits);
  const encoded = payload.toString(36).toUpperCase().padStart(9, '0');
  return `X-HM://${encoded}${normalizedSetupId}`;
}

/** Deletes all bridge identity, pairing, identifier-cache and controller data from `storage`. */
export function clearBridgeStorage(storage: HomeKitStorage): void {
  storage.delete(STORAGE_KEYS.identity);
  storage.delete(STORAGE_KEYS.accessoryInfo);
  storage.delete(STORAGE_KEYS.identifierCache);
  storage.delete(STORAGE_KEYS.controllerStorage);
}

/**
 * Loads the persisted bridge identity or mints a fresh one.
 * Whenever a new identity is created (including recovery from a missing or corrupt identity), every
 * other stored key is cleared first so a new MAC can never inherit old pairings or identifier caches.
 */
export function loadOrCreateIdentity(storage: HomeKitStorage): HomeKitIdentity {
  const raw = storage.get(STORAGE_KEYS.identity);
  if (raw !== null) {
    try {
      const parsed = HomeKitIdentitySchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // Corrupt identity JSON falls through to clear stale state and mint a clean identity.
    }
  }
  clearBridgeStorage(storage);
  const identity: HomeKitIdentity = {
    username: generateMacAddress(),
    pincode: generatePincode(),
    setupId: generateSetupId(),
  };
  storage.set(STORAGE_KEYS.identity, JSON.stringify(identity));
  return identity;
}
