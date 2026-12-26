/**
 * From what Google Play services says about a device it opened for the Home box to the pairing code the Home box takes
 * (`matter.commission`). Play services gives the one-time passcode and the address, but not the number the device
 * announces itself with (its discriminator), so that comes from what the device says on the home network. Pure.
 */

/** A device open for a second controller, as Play services describes it. */
export interface MatterWindow {
  passcode: number;
  address: string;
  port: number;
  vendorId: number;
  productId: number;
}

/** A service on the home network (`_matterc._udp`), as `whombat-lan` finds it. */
export interface MatterService {
  addresses: string[];
  port: number;
  txt: Record<string, string>;
}

/** The type a Matter device announces itself under while it can be added. */
export const MATTER_COMMISSIONABLE = '_matterc._udp';

interface Announced {
  discriminator: number;
  vendorId: number | null;
  productId: number | null;
  addresses: string[];
  port: number;
}

const whole = (text: string | undefined, max: number): number | null => {
  if (!text || !/^\d{1,5}$/.test(text)) return null;
  const n = Number(text);
  return n <= max ? n : null;
};

/** What a device says about itself, or null when it can't be added now or says nothing usable. */
function announced({ addresses, port, txt }: MatterService): Announced | null {
  const discriminator = whole(txt.D, 0xfff);
  if (discriminator === null || (txt.CM !== '1' && txt.CM !== '2')) return null;
  const [vendor, product] = (txt.VP ?? '').split('+');
  return {
    discriminator,
    vendorId: whole(vendor, 0xffff),
    productId: whole(product, 0xffff),
    addresses: addresses.map(plainAddress),
    port,
  };
}

/** Without the interface (`fe80::1%wlan0`), in small letters: the two sides write it differently. */
const plainAddress = (address: string) => (address.split('%')[0] ?? '').toLowerCase();

/**
 * Which of the devices on the network is the one Play services opened: the one at its address, or, when nothing else
 * fits (`last`), the only one of its make and model. One device can have several addresses, and Android before 14 hears
 * just one of them. Two that fit stay a question, never a guess: the Home box would try the code on the wrong one.
 */
export function openedDevice(
  window: MatterWindow,
  services: readonly MatterService[],
  last: boolean,
): Announced | null {
  const found = services.flatMap((s) => announced(s) ?? []);
  const at = plainAddress(window.address);
  const here = found.filter((d) => d.port === window.port && d.addresses.includes(at));
  if (here.length) return only(here);
  if (!last) return null;
  return only(found.filter((d) => d.vendorId === window.vendorId && d.productId === window.productId));
}

/** The one device in a list that may name it twice. */
function only(devices: Announced[]): Announced | null {
  const [first] = devices;
  return first && devices.every((d) => d.discriminator === first.discriminator) ? first : null;
}

const BASE38 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.';

/** Matter's Base38: three bytes to five characters, two to four, one to two, the lowest first. */
function base38(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = bytes.subarray(i, i + 3);
    let value = chunk.reduceRight((sum, byte) => sum * 256 + byte, 0);
    for (let n = [0, 2, 4, 5][chunk.length] ?? 0; n > 0; n--) {
      text += BASE38[value % 38];
      value = Math.floor(value / 38);
    }
  }
  return text;
}

/** Passcodes Matter forbids: 0, eight equal digits, and the two everyone would try. */
function passcodeOk(passcode: number): boolean {
  if (!Number.isInteger(passcode) || passcode < 1 || passcode > 99_999_998) return false;
  const digits = String(passcode).padStart(8, '0');
  return !/^(\d)\1{7}$/.test(digits) && digits !== '12345678' && digits !== '87654321';
}

/**
 * The device's pairing code as its QR text (`MT:…`): the long form names the device exactly, where the 11 digits hold
 * only a sixteenth of that. It says the device is on the network, so the Home box looks for it there. Null when Play
 * services gave a passcode that can't be one. Maker and model are what the device itself announces: the Home box
 * passes over a device whose own differ from the code's.
 */
export function pairingCode(window: MatterWindow, device: Announced): string | null {
  if (!passcodeOk(window.passcode)) return null;
  const bits: [value: number, length: number][] = [
    [0, 3], // the payload's version
    [device.vendorId ?? window.vendorId, 16],
    [device.productId ?? window.productId, 16],
    [0, 2], // nothing special to do before pairing
    [ON_THE_NETWORK, 8],
    [device.discriminator, 12],
    [window.passcode, 27],
    [0, 4],
  ];
  const bytes = new Uint8Array(11);
  let at = 0;
  for (const [value, length] of bits)
    for (let i = 0; i < length; i++, at++)
      if (Math.floor(value / 2 ** i) % 2) bytes[at >> 3] = (bytes[at >> 3] ?? 0) | (1 << (at & 7));
  return `MT:${base38(bytes)}`;
}

/** Matter's “found on the IP network” bit of how a device can be discovered. */
const ON_THE_NETWORK = 4;

/** Why the phone's own setup stopped before the Home box could have the device. */
export type PhoneStop =
  | 'cancelled'
  | 'no_device'
  | 'wifi'
  | 'thread'
  | 'permission'
  | 'code'
  | 'full'
  | 'phone';

const STOPS: Record<Exclude<PhoneStop, 'phone'>, readonly number[]> = {
  // CommonStatusCodes.CANCELED, SETUP_CANCELED_BY_USER.
  cancelled: [16, 49232],
  // Not heard over Bluetooth or the network, or it went quiet.
  no_device: [49212, 49213, 49214, 49228, 49233],
  // This phone isn't on Wi-Fi, or the device couldn't join it.
  wifi: [49202, 49225],
  // No Thread network, no border router, or the device couldn't join.
  thread: [49223, 49224, 49226],
  permission: [49211],
  code: [49201, 49209, 49215],
  full: [49222],
};

/** Google's number for why it stopped (`MatterCommissioningStatusCodes`), as the app says it; `phone` for any other. */
export function phoneStopOf(status: number | null | undefined): PhoneStop {
  for (const [stop, codes] of Object.entries(STOPS) as [Exclude<PhoneStop, 'phone'>, readonly number[]][])
    if (status != null && codes.includes(status)) return stop;
  return 'phone';
}
