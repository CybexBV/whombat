/**
 * `whombat-lan` — finding a Whombat Home box on the Wi-Fi, so a person with no other Whombat can add one. The box
 * announces itself by mDNS/DNS-SD (`_whombat-homebox._tcp`, `@whombat/home-api`'s `HOME_BOX_MDNS_SERVICE`) with a
 * TXT record that says its Home API version, whether it is paired, its handle and whether it was claimed. The native
 * side browses (`android/`, Kotlin with NsdManager; `ios/`, Swift with NWBrowser) and hands back what it heard; what
 * counts as a box is decided here, so both phones agree and a test can check it. Without the native module (tests,
 * the web, a build from before it) nothing can be found: the browse says `unavailable`.
 */
import { requireOptionalNativeModule } from 'expo';

/**
 * The service type a Home box announces. A copy of `HOME_BOX_MDNS_SERVICE` (the phone app doesn't depend on the Home
 * API package); iOS also needs it in `NSBonjourServices` (app.config.cjs).
 */
export const HOME_BOX_SERVICE = '_whombat-homebox._tcp';

/** A box's handle: eight letters and digits from the base32 alphabet. */
const HANDLE = /^[a-z2-7]{8}$/;
const API_VERSION = /^\d+\.\d+$/;
const DEFAULT_TIMEOUT_MS = 4000;
/** Time on top of the browse for the native side to answer before the app gives up on it. */
const ANSWER_GRACE_MS = 3000;

export interface LanHomeBox {
  /** The box's handle. */
  box: string;
  /** Its IPv4 address on the home network. */
  address: string;
  port: number;
  /** The Home API version it speaks (`2.3`), or null when it didn't say one that reads as a version. */
  api: string | null;
  /** `waiting` to be paired, `paired`, or null when it said something else. */
  state: 'waiting' | 'paired' | null;
  claimed: boolean;
  /** The name it announces itself under. */
  name: string;
}

export type LanFailure = 'denied' | 'unavailable' | 'failed';

export type LanBrowse = { ok: true; boxes: LanHomeBox[] } | { ok: false; reason: LanFailure };

/** A service as the native side found it. */
export interface LanService {
  name: string;
  host?: string | null;
  addresses: string[];
  port: number;
  txt: Record<string, string>;
}

interface NativeWhombatLan {
  browse(serviceType: string, timeoutMs: number): Promise<LanService[]>;
  /** Android only: `browse` with every address, IPv6 too. */
  browseAll?(serviceType: string, timeoutMs: number): Promise<LanService[]>;
}

function nativeLan(): NativeWhombatLan | null {
  return requireOptionalNativeModule<NativeWhombatLan>('WhombatLan');
}

/** Looks for Home boxes on the Wi-Fi for a few seconds. */
export async function browseHomeBoxes(options: { timeoutMs?: number } = {}): Promise<LanBrowse> {
  const native = nativeLan();
  if (!native) return { ok: false, reason: 'unavailable' };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The native side always answers at its deadline; this only keeps a screen from waiting forever if it doesn't.
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('The search for boxes didn’t answer.')),
      timeoutMs + ANSWER_GRACE_MS,
    );
  });
  try {
    const services = await Promise.race([native.browse(HOME_BOX_SERVICE, timeoutMs), late]);
    return { ok: true, boxes: homeBoxesFromServices(Array.isArray(services) ? services : []) };
  } catch (error) {
    return { ok: false, reason: lanErrorReason(error) };
  } finally {
    clearTimeout(timer);
  }
}

/** Every service of one type on the home network, with all its addresses (Android); none when it can't look. */
export async function browseServices(type: string, timeoutMs: number): Promise<LanService[]> {
  try {
    const services = await nativeLan()?.browseAll?.(type, timeoutMs);
    return Array.isArray(services) ? services : [];
  } catch {
    return [];
  }
}

/**
 * The Home boxes among the services found: each with a valid handle and an address on a private network (the box is
 * on the home network, so a public address is a mistake or someone else's record), once per handle (the first wins).
 */
export function homeBoxesFromServices(services: unknown[]): LanHomeBox[] {
  const boxes: LanHomeBox[] = [];
  const seen = new Set<string>();
  for (const service of services) {
    const box = homeBoxOf(service);
    if (!box || seen.has(box.box)) continue;
    seen.add(box.box);
    boxes.push(box);
  }
  return boxes;
}

function homeBoxOf(service: unknown): LanHomeBox | null {
  if (!service || typeof service !== 'object') return null;
  const { name, addresses, port, txt } = service as Partial<Record<keyof LanService, unknown>>;
  const record = txt && typeof txt === 'object' ? (txt as Record<string, unknown>) : {};
  const handle = record.box;
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return null;
  const address = Array.isArray(addresses) ? addresses.find(isPrivateIpv4) : undefined;
  if (typeof address !== 'string') return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const api = typeof record.api === 'string' && API_VERSION.test(record.api) ? record.api : null;
  const state = record.state === 'waiting' || record.state === 'paired' ? record.state : null;
  return {
    box: handle,
    address,
    port,
    api,
    state,
    claimed: record.claimed === 'yes',
    name: typeof name === 'string' && name ? name : handle,
  };
}

/** A dotted IPv4 address in 10/8, 172.16/12, 192.168/16 or the link-local 169.254/16. */
function isPrivateIpv4(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false;
  const [a, b, c, d] = parts.map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return (
    a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  );
}

/** Why a browse failed, from the native side's rejection: its code, else words in its message. */
export function lanErrorReason(error: unknown): LanFailure {
  const { code, message } = (error && typeof error === 'object' ? error : {}) as {
    code?: unknown;
    message?: unknown;
  };
  if (code === 'denied' || code === 'unavailable' || code === 'failed') return code;
  const text = typeof message === 'string' ? message.toLowerCase() : '';
  if (/denied|-65570/.test(text)) return 'denied';
  if (/unavailable/.test(text)) return 'unavailable';
  return 'failed';
}
