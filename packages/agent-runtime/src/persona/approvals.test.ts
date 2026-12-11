/**
 * The line a turn woken by a yes opens with: yeses given together wake the agent once, and the line names every one
 * of them, so it does them all in that turn.
 */
import type { Approval } from '@whombat/core';
import { deployApproval } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { grantedApprovalLine } from './approvals';

const names: Record<string, string> = { prn_mara: 'Mara', prn_joris: 'Joris' };
const nameOf = (id: string) => names[id] ?? 'Someone';

const custom = (number: number, title: string, decidedById = 'prn_mara'): Approval =>
  deployApproval({
    id: `apr_custom-${number}`,
    number,
    action: { type: 'custom', params: { name: title.toLowerCase(), keyId: 'deploy.staging', data: {} } },
    title,
    state: 'approved',
    decidedById,
  });

describe('grantedApprovalLine', () => {
  it('names the other yeses given together, with their numbers, after the turn’s own', () => {
    const line = grantedApprovalLine(
      {
        grantedApproval: custom(21, 'Delete old-report.pdf'),
        alsoApproved: [custom(22, 'Delete draft.pdf'), custom(23, 'Delete copy.pdf')],
      },
      nameOf,
    );
    const [own, also] = (line ?? '').split('\n');
    expect(own).toContain('Delete old-report.pdf');
    expect(own).toContain('#21');
    expect(also).toContain('Mara also approved');
    expect(also).toContain('Delete draft.pdf (#22)');
    expect(also).toContain('Delete copy.pdf (#23)');
  });

  it('names everyone who said yes when several people did', () => {
    const line = grantedApprovalLine(
      {
        grantedApproval: custom(21, 'Delete old-report.pdf'),
        alsoApproved: [custom(22, 'Delete draft.pdf', 'prn_joris'), custom(23, 'Delete copy.pdf')],
      },
      nameOf,
    );
    expect(line?.split('\n')[1]).toMatch(/^Joris and Mara also approved/);
  });

  it('still names the other yeses when the turn’s own is no longer approved', () => {
    const line = grantedApprovalLine(
      { grantedApproval: null, alsoApproved: [custom(22, 'Delete draft.pdf')] },
      nameOf,
    );
    expect(line).toContain('Mara approved');
    expect(line).toContain('Delete draft.pdf (#22)');
  });

  it('is the one approval’s line alone when nothing else was approved with it', () => {
    const line = grantedApprovalLine(
      { grantedApproval: custom(21, 'Delete old-report.pdf'), alsoApproved: [] },
      nameOf,
    );
    expect(line?.split('\n')).toHaveLength(1);
    expect(line).not.toContain('also approved');
    expect(grantedApprovalLine({}, nameOf)).toBeNull();
  });
});
