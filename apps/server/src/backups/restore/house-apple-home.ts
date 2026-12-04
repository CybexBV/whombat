/**
 * Apple Home's picks from a backup file, on the devices here. Kept apart from the restore's database work so the door
 * rules can be checked on their own: a restored door must never let Apple Home do more than the file allowed.
 */
import type { HouseAppleHomeDoorPolicy, HouseAppleHomePicks, HouseAppleHomeSettings } from '@whombat/core';
import { HouseAppleHomeSettings as Settings } from '@whombat/core';

const DOOR_POLICY_RANK: Record<HouseAppleHomeDoorPolicy, number> = {
  read_only: 0,
  safe_only: 1,
  allow_act: 2,
};

/** Every device id the picks name, the doors' own rules (object keys) included. */
export function appleHomePickIds(picks: HouseAppleHomePicks): string[] {
  return [
    ...new Set([
      ...picks.exposedDeviceIds,
      ...picks.doors.exposedDeviceIds,
      ...Object.keys(picks.doors.devicePolicies),
    ]),
  ];
}

/**
 * The picks on the devices here. `here` maps a file device id to its id here, for the devices that came back; one
 * that didn't is no longer picked. Each door here takes the strictest rule of every file door that became it (its own
 * rule, else the default), and keeps it as its own whenever one of them had its own or it is stricter than the default.
 */
export function remapAppleHomePicks(
  settings: HouseAppleHomeSettings,
  here: ReadonlyMap<string, string>,
): HouseAppleHomeSettings | null {
  const { picks } = settings;
  const own = picks.doors.devicePolicies;
  const fallback = picks.doors.actionPolicy;
  const rules = new Map<string, { policy: HouseAppleHomeDoorPolicy; own: boolean }>();
  for (const fileId of new Set([...picks.doors.exposedDeviceIds, ...Object.keys(own)])) {
    const id = here.get(fileId);
    if (!id) continue;
    const policy = own[fileId] ?? fallback;
    const have = rules.get(id);
    rules.set(id, {
      policy: have && DOOR_POLICY_RANK[have.policy] < DOOR_POLICY_RANK[policy] ? have.policy : policy,
      own: (have?.own ?? false) || own[fileId] !== undefined,
    });
  }
  const devicePolicies: Record<string, HouseAppleHomeDoorPolicy> = {};
  for (const [id, rule] of rules) {
    if (rule.own || DOOR_POLICY_RANK[rule.policy] < DOOR_POLICY_RANK[fallback])
      devicePolicies[id] = rule.policy;
  }
  const mapped = (ids: readonly string[]) => [...new Set(ids.flatMap((fileId) => here.get(fileId) ?? []))];
  const parsed = Settings.safeParse({
    enabled: settings.enabled,
    picks: {
      exposedDeviceIds: mapped(picks.exposedDeviceIds),
      doors: {
        exposedDeviceIds: mapped(picks.doors.exposedDeviceIds),
        actionPolicy: fallback,
        devicePolicies,
      },
    },
  });
  return parsed.success ? parsed.data : null;
}
