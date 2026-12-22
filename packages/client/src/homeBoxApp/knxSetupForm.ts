import {
  KNX_MAPPING_BATCH,
  KnxGroupAddress,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxMappingChange,
  knxMappingConflicts,
  Name,
} from '@whombat/home-api/v2';
import type { EtsProjectCandidate } from './etsProject';
import type { KnxSetupDraft, KnxSetupIssue, KnxSetupRow, KnxSetupState, KnxSetupStatus } from './knxSetup';

export function blankLight(): KnxSetupRow {
  return { name: '', room: null, dpt: null, feedback: '', command: '' };
}

/** Choosing a feedback group sets its explicit data type. Never infer a partner, direction or room. */
export function editLight(draft: KnxSetupDraft, index: number, patch: Partial<KnxSetupRow>): KnxSetupDraft {
  const rows = draft.rows.map((row, i) => {
    if (i !== index) return row;
    const updated = { ...row, ...patch };
    if (draft.source === 'ets') {
      const feedback = draft.candidates.find((group) => group.address === updated.feedback);
      updated.dpt = feedback?.dpt ?? null;
      if (updated.feedback !== row.feedback) updated.command = '';
    }
    return updated;
  });
  return { ...draft, rows };
}

/** Known primary points across all pages. Home checks all channels, other devices and wildcard claims too. */
export function mappedGroups(status: KnxSetupStatus): Map<string, string> {
  const groups = new Map<string, string>();
  for (const light of status.lights) {
    if (light.feedback) groups.set(light.feedback, light.device);
    if (light.command) groups.set(light.command, light.device);
  }
  return groups;
}

function checkGroup(group: EtsProjectCandidate | undefined, dpt: string): KnxSetupIssue['why'] | null {
  if (!group) return 'not_in_project';
  if (group.alreadyMapped) return 'in_use';
  if (group.duplicate) return 'duplicate';
  return group.dpt === dpt ? null : 'mismatch';
}

/** Construct a fresh wire object from just the reviewed fields. No file details or unselected groups can cross. */
export function checkLights(
  draft: KnxSetupDraft,
  rooms: KnxSetupState['rooms'],
  status: KnxSetupStatus,
): { issues: KnxSetupIssue[]; change: Extract<KnxMappingChange, { kind: 'add' }> | null } {
  const issues: KnxSetupIssue[] = [];
  const claims = mappedGroups(status);
  const candidates = new Map(draft.candidates.map((group) => [group.address, group]));
  const lights = draft.rows.map((row, index): KnxLightDraft => {
    const name = row.name.trim();
    const dpt = row.dpt ?? '';
    const feedback = row.feedback.trim() || null;
    const command = row.command.trim() || null;
    function issue(why: KnxSetupIssue['why'], address: string | null = null) {
      issues.push({ index, why, address, device: null });
    }
    if (!Name.safeParse(name).success) issue('name');
    for (const [address, invalid] of [
      [feedback, 'invalid_feedback'],
      [command, 'invalid_command'],
    ] as const) {
      if (!address) continue;
      if (!KnxGroupAddress.safeParse(address).success) {
        issue(invalid);
      } else if (draft.source === 'ets' && !claims.has(address)) {
        const problem = checkGroup(candidates.get(address), dpt);
        if (problem) issue(problem, address);
      }
    }
    return { name, room: row.room || null, dpt, feedback, command };
  });
  issues.push(
    ...knxMappingConflicts(lights, new Set(rooms.map((room) => room.id)), (address) => claims.get(address)),
  );
  if (issues.length || !lights.length || lights.length > KNX_MAPPING_BATCH) return { issues, change: null };
  return { issues, change: { kind: 'add', source: draft.source, lights } };
}

export function connected<T extends Pick<KnxSetupStatus, 'interface' | 'tunnel'>>(
  status: T | null,
): status is T {
  return !!status?.interface && status.tunnel === 'connected';
}

export function canCheckFeedback(light: KnxMappedLight | undefined): light is KnxMappedLight {
  return (
    !!light &&
    light.source !== 'imported' &&
    (light.control === 'waiting' || light.control === 'verified') &&
    (light.dpt === '1.001' || light.dpt === '5.001') &&
    !!light.feedback &&
    !!light.command &&
    light.feedback !== light.command
  );
}

/** Never infer verification from a reading. The box must also report recent independent feedback. */
export function verifiedLight(state: KnxSetupState, device: string): KnxMappedLight | null {
  if (!connected(state.status) || state.draft || state.feedback?.device !== device || !state.feedback.value)
    return null;
  const light = state.status.lights.find((row) => row.device === device);
  return canCheckFeedback(light) && light.control === 'verified' ? light : null;
}
