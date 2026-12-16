/**
 * Fixing a device from the phone or the web when it stops answering or its battery runs low: the checks anyone can do
 * by hand, in the order that helps most for how the device is connected, then adding it again (an owner's or admin's,
 * through the existing Zigbee, Hue, Matter or network steps), replacing it, and Whombat support (the owner's). Nothing
 * here switches or removes anything: each step names what to do, and its action opens the page that does it.
 */
import type { DeviceHealth, DeviceKind, Maker } from '@whombat/home-api';
import type { HomeRole } from '@whombat/home-api/v2';
import type { EverydayAccess } from './everydayAccess';
import { homeEverydayWords } from './everydaySetup';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/** How a device gets added again: Zigbee's join window, pairing the Hue Bridge, a Matter code, or the network. */
export type EverydayAgain = 'zigbee' | 'hue' | 'matter' | 'network';

export interface EverydayRepairInput {
  device: { name: string; maker: Maker; kind: DeviceKind };
  health: Pick<DeviceHealth, 'state' | 'battery'> | null | undefined;
  access: Pick<EverydayAccess, 'repairChecks' | 'repairActions' | 'remoteHelp'>;
  /** The person's role, so the last resort speaks to them: an admin asks the owner, an owner away waits for home. */
  role?: HomeRole | null;
}

export interface EverydayRepairView {
  title: string;
  lead: string;
  /** What to check by hand, in order. */
  checks: string[];
  /** Adding it again: the words for everyone who may, the action for an owner or admin. */
  again: { text: string; action: { kind: EverydayAgain; label: string } } | null;
  replace: string | null;
  /** The last resort: remote help for the owner, telling them for anyone else. */
  help: { text: string; action: string | null };
  checkAgain: string;
}

/** How a maker's device is added again; null for wired equipment an installer sets up. */
export function everydayAgainOf(maker: Maker): EverydayAgain | null {
  switch (maker) {
    case 'zigbee':
      return 'zigbee';
    case 'hue':
      return 'hue';
    case 'matter':
      return 'matter';
    case 'shelly':
    case 'homewizard':
    case 'p1':
    case 'connector':
      return 'network';
    default:
      return null;
  }
}

/** The checks by hand for how the device is connected, after its power. */
function checksOf(maker: Maker, w: ReturnType<typeof homeEverydayWords>['repair']): string[] {
  switch (maker) {
    case 'zigbee':
      return [w.power, w.zigbeeNear];
    case 'hue':
      return [w.power, w.hueBridge];
    case 'matter':
      return [w.power, w.wifi, w.thread];
    case 'shelly':
    case 'homewizard':
    case 'p1':
      return [w.power, w.wifi];
    case 'connector':
      return [w.connector];
    case 'knx':
      return [w.knxBus];
    default:
      return [w.wired];
  }
}

/**
 * The last resort: remote help for the owner, live; once home is in reach again for the owner away; asking the owner
 * for an admin; telling the owner or an admin for anyone else.
 */
function helpOf(
  input: EverydayRepairInput,
  w: ReturnType<typeof homeEverydayWords>['repair'],
): EverydayRepairView['help'] {
  if (input.access.remoteHelp) return { text: w.help, action: w.helpAction };
  if (input.role === 'owner') return { text: w.helpLater, action: null };
  if (input.role === 'admin') return { text: w.helpAdmin, action: null };
  return { text: w.member, action: null };
}

/** The steps for a device that needs a look; null while it answers and its battery is fine. */
export function everydayRepairView(
  input: EverydayRepairInput,
  locale?: string | null,
): EverydayRepairView | null {
  const state = input.health?.state;
  if (!input.access.repairChecks || !state || state === 'ok') return null;
  const w = homeEverydayWords(locale).repair;
  const name = input.device.name;
  if (state === 'battery_low')
    return {
      title: w.title,
      lead: fill(w.batteryLow, { name }),
      checks: [w.battery],
      again: null,
      replace: null,
      help: helpOf(input, w),
      checkAgain: w.checkAgain,
    };
  const kind = everydayAgainOf(input.device.maker);
  const again =
    kind && input.access.repairActions
      ? { text: w.again[kind], action: { kind, label: w.againAction[kind] } }
      : null;
  return {
    title: w.title,
    lead: fill(state === 'not_responding' ? w.notResponding : w.unknown, { name }),
    checks: checksOf(input.device.maker, w),
    again,
    replace: input.access.repairActions ? w.replace : null,
    help: helpOf(input, w),
    checkAgain: w.checkAgain,
  };
}
