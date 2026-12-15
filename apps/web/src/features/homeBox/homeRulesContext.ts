/**
 * What every automation screen of a shared Home box shares (Home API 2.1), held by `HomeRulesProvider` in
 * `HomeRules.tsx`: the session, who may change automations, every automation, the names their lines use, and the
 * devices and rooms the editors pick from. Its own module, so the pages and the editors read it without importing
 * each other.
 */
import type { DeviceRow, HomeRulesOptions } from '@whombat/client/home-box';
import type { HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import type { HomeRuleSwitching, useHomeRules } from '@whombat/client/home-box-app/react';
import { createContext, useContext, useEffect } from 'react';

export interface HomeRulesHere {
  app: HomeAppApi;
  /** Where the Home box's pages start (`/homebox/<key>`). */
  base: string;
  role: HomeRole | null;
  /** The minor of Home API 2 the Home box speaks: from 8 rules also take its mode, presence and messages. */
  minor: number;
  /** Owners and admins switch, delete, switch over, and make and change automations and scenes. */
  may: boolean;
  /** The home's name, as the assistant's first message names it. */
  home: string;
  o: HomeRulesOptions;
  /** The rooms in Rooms' order (floor, then room). */
  roomOrder: readonly string[];
  /** The rooms with their names, in Rooms' order, and every device: what the editors pick from. */
  rooms: readonly { id: string; name: string }[];
  devices: readonly DeviceRow[];
  /** Every automation the Home box runs, all pages read. */
  rules: ReturnType<typeof useHomeRules>;
  switching: HomeRuleSwitching;
}

export const RulesContext = createContext<HomeRulesHere | null>(null);
export const RulesDemandContext = createContext<(() => void) | null>(null);

/** The shared Home box's automations, or null on a Whombat's own Home and on a Home box below 2.1. */
export function useHomeRulesHere(): HomeRulesHere | null {
  const value = useContext(RulesContext);
  const demand = useContext(RulesDemandContext);
  useEffect(() => {
    if (value) demand?.();
  }, [value, demand]);
  return value;
}
