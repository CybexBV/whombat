/** The agent's commands (Whombat agent-computer.md, one-person.md OP-07): the `run_command` approval, copy and contracts. */
import { describe, expect, it } from 'vitest';
import { deployApproval, dusty, mara, NOW, names, TZ } from '../__fixtures__/world.js';
import {
  actionCopy,
  approvalCopy,
  approvalInboxText,
  approvalView,
  approve,
  undoBlock,
} from '../approvals/index.js';
import {
  AuthorizeCommandBody,
  AuthorizeWaitQuery,
  CommandKeyPath,
  RunnerNotifyBody,
  TurnKeys,
} from '../contracts/runner.js';
import { AgentApprovalAction, Approval, ApprovalAction, isAgentApprovalAction } from '../domain/approval.js';
import { actionKey, actionScope, describeAction, describeActionForLog } from '../keys/actions.js';
import { KEY_CATALOG } from '../keys/catalog.js';
import {
  COMMAND_EXIT_CODES,
  CommandAllowance,
  commandAllowanceLine,
  commandBlockedText,
  commandTimedOutText,
  commandWhy,
  commandWhyNeededText,
} from './index.js';

const DUSTY = dusty.id;
const MARA = { id: mara.id, kind: 'person' as const };
const T = '2026-10-02T09:00:00.000Z';

const action = ApprovalAction.parse({
  type: 'run_command',
  params: {
    command: 'ssh web-1 "cd /srv/app && ./deploy.sh"',
    category: 'deploy_production',
    target: 'web-1',
    reason: 'Deploy the new pricing page',
  },
});

function runCommand(over: Partial<Approval> = {}): Approval {
  const copy = actionCopy(action, names, DUSTY);
  return Approval.parse(
    deployApproval({
      requesterId: DUSTY,
      keyId: 'deploy.production',
      action,
      title: copy.title,
      question: copy.question,
      target: copy.target,
      whatHappens: [copy.runs],
      conditions: [
        {
          id: 'person',
          kind: 'person_approves',
          label: 'You say yes',
          met: false,
          approverIds: [mara.id],
        },
      ],
      involvedIds: [],
      ...over,
    }),
  );
}

describe('run_command action (AC-41)', () => {
  it('is the server’s, never an agent’s', () => {
    expect(isAgentApprovalAction(action)).toBe(false);
    expect(AgentApprovalAction.safeParse(action).success).toBe(false);
    expect(
      ApprovalAction.safeParse({
        type: 'run_command',
        params: { command: '', category: 'deploy', target: null, reason: null },
      }).success,
    ).toBe(false);
    expect(
      ApprovalAction.safeParse({
        type: 'run_command',
        params: { command: 'x'.repeat(8001), category: 'deploy', target: null, reason: null },
      }).success,
    ).toBe(false);
    expect(
      ApprovalAction.safeParse({
        type: 'run_command',
        params: { command: 'ls', category: 'rm', target: null, reason: null },
      }).success,
    ).toBe(false);
  });

  it('needs its category’s key and never logs the command', () => {
    expect(actionKey(action)).toBe('deploy.production');
    expect(actionScope(action)).toEqual({});
    const push = ApprovalAction.parse({
      type: 'run_command',
      params: { command: 'git push origin main', category: 'push_main', target: 'main', reason: null },
    });
    expect(actionKey(push)).toBe('branch.main.push');
    expect(actionScope(push)).toEqual({ branch: 'main' });
    // The log names the target, never the command itself.
    expect(describeAction(action)).toContain('web-1');
    expect(describeActionForLog(action)).toContain('web-1');
    expect(describeActionForLog(action)).not.toContain('deploy.sh');
  });

  it('shows the command and its three scopes while pending, its copy made from the action', () => {
    const copy = actionCopy(action, names, DUSTY);
    expect(copy.runs).toContain('ssh web-1');
    expect(copy.runs).not.toContain('computer');
    expect(approvalCopy({ ...runCommand(), requesterId: DUSTY }, names).matchesStored).toBe(true);
    const view = approvalView(runCommand(), { names, viewer: MARA, now: NOW, timeZone: TZ });
    expect(view.phase).toBe('needs_person');
    expect(view.content).toEqual({ label: 'COMMAND', text: 'ssh web-1 "cd /srv/app && ./deploy.sh"' });
    expect(view.scopeChoices?.map((c) => c.scope)).toEqual(['once', 'task', 'agent']);
    expect(view.canApprove).toBe(true);
  });

  it('offers only a yes for once on a command that can only be allowed once', () => {
    const view = approvalView(
      { ...runCommand(), scope: 'once' },
      { names, viewer: MARA, now: NOW, timeZone: TZ },
    );
    expect(view.scopeChoices).toBeNull();
    expect(view.cta).toBe('Allow once');
    expect(view.canApprove).toBe(true);
  });

  it('says why the agent runs it, under the title; a web or browser call’s reason is no why', () => {
    const ctx = { names, viewer: MARA, now: NOW, timeZone: TZ };
    expect(approvalView(runCommand(), ctx).why).toBe('Deploy the new pricing page');
    const lower = (reason: string | null, category = 'deploy_production') =>
      approvalView(
        runCommand({
          action: ApprovalAction.parse({
            type: 'run_command',
            params: { ...action.params, category, reason },
          }),
        }),
        ctx,
      ).why;
    expect(lower('stop the soak test first')).toBe('Stop the soak test first');
    expect(lower(null)).toBeNull();
    expect(lower('  ')).toBeNull();
    expect(lower('https://docs.example.com/a', 'web')).toBeNull();
    // The phone's notification and the needs-you list say it too.
    expect(approvalInboxText(runCommand(), { names })).toContain('Deploy the new pricing page');
  });

  it('has no Undo once allowed, and only commands offer the three scopes', () => {
    const decided = (scope: Approval['scope']) => {
      const r = approve(runCommand(), MARA, T);
      if (!r.ok) throw new Error(r.error);
      return { ...r.approval, scope };
    };
    const ctx = { names, viewer: MARA, now: NOW, timeZone: TZ };
    expect(approvalView(decided('once'), ctx).canUndo).toBe(false);
    expect(undoBlock(decided('once'))).toBe('already_executed');
    // A deploy card offers Approve and “Always allow” since 0.44 (RA-06), never a command's three.
    const other = approvalView(Approval.parse(deployApproval()), ctx);
    expect(other.scopeChoices?.map((c) => c.scope)).toEqual(['once', 'agent']);
    // Other approvals have no scope choices.
    const other2 = approvalView(
      Approval.parse(
        deployApproval({
          keyId: 'pr.open',
          action: { type: 'custom', params: { name: 'Open a pull request', keyId: 'pr.open', data: {} } },
        }),
      ),
      ctx,
    );
    expect(other2.scopeChoices).toBeNull();
    // Older approvals carry no scope.
    expect(Approval.parse(deployApproval()).scope).toBeUndefined();
  });
});

describe('command copy and allowances (AC-41, AC-42)', () => {
  it('tells the agent what happened, and which tool asks for the key', () => {
    const blocked = commandBlockedText('deploy_production', 'Dusty');
    expect(blocked).toContain('Dusty');
    expect(blocked).toContain('request_approval (grant_key)');
    expect(commandTimedOutText(15)).toContain('15 minutes');
    expect(commandTimedOutText(1)).toContain('1 minute;');
    // The runner exits with these when a command is refused or nobody answered.
    expect(COMMAND_EXIT_CODES).toEqual({ refused: 126, timedOut: 125 });
  });

  it('lists and removes allowances under the agent', () => {
    const allowance = CommandAllowance.parse({
      id: 'cma_1',
      agentId: DUSTY,
      keyId: 'deploy.production',
      command: 'ssh web-1 ./deploy.sh',
      target: 'web-1',
      createdById: mara.id,
      createdAt: T,
    });
    expect(commandAllowanceLine(allowance)).toBe('web-1 · Deploy to production');
    expect(commandAllowanceLine({ keyId: 'deploy', target: null })).toBe('Deploy');
    expect(CommandAllowance.safeParse({ ...allowance, id: 'apr_1' }).success).toBe(false);
  });
});

describe('the runner’s command API (AC-30, AC-31, AC-40…AC-42; 3.0 CT-1531, CT-1532, CT-1538)', () => {
  const lease = { dispatchId: 'dsp_1', attempt: 1, runnerId: 'rnr_1' };

  it('authorizes commands of a known category and waits for a person', () => {
    expect(
      AuthorizeCommandBody.safeParse({ ...lease, command: 'fly deploy', category: 'x', target: null })
        .success,
    ).toBe(false);
    expect(AuthorizeWaitQuery.parse({ dispatchId: 'dsp_1', attempt: '2', runnerId: 'rnr_1' })).toEqual({
      dispatchId: 'dsp_1',
      attempt: 2,
      runnerId: 'rnr_1',
      waitMs: 25_000,
    });
  });

  it('hands over the turn’s keys with safe paths, and takes a background job’s notice', () => {
    for (const ok of ['id_web', 'ssh/config', 'ssh/known_hosts', 'a/b/c/d', '.hidden'])
      expect(CommandKeyPath.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['/etc/passwd', '../x', 'a/../b', '.', '..', 'a//b', 'a/b/c/d/e', 'a b', ''])
      expect(CommandKeyPath.safeParse(bad).success, bad).toBe(false);
    const keys = TurnKeys.parse({
      files: [{ path: 'ssh/id_web', mode: '600', base64: 'AAAA' }],
      env: [{ name: 'CLOUDFLARE_API_TOKEN', value: 'secret' }],
      entries: [{ entryId: 'vlt_cf', name: 'Cloudflare' }],
    });
    expect(keys.files[0]?.mode).toBe('600');
    expect(TurnKeys.safeParse({ ...keys, env: [{ name: 'lower', value: 'x' }] }).success).toBe(false);
    const notice = {
      fromDispatchId: 'dsp_1',
      attempt: 1,
      runnerId: 'rnr_1',
      eventId: 'job-1-done',
      text: 'Done.',
    };
    expect(RunnerNotifyBody.parse(notice).eventId).toBe('job-1-done');
    expect(RunnerNotifyBody.safeParse({ ...notice, text: '' }).success).toBe(false);
    expect(RunnerNotifyBody.safeParse({ ...notice, eventId: 'x' }).success).toBe(false);
  });
});

describe('a command’s why', () => {
  it('is the comment lines it starts with, and the rest is what runs', () => {
    expect(commandWhy('# why: stop the soak test first\nsudo systemctl stop soak')).toEqual({
      why: 'stop the soak test first',
      command: 'sudo systemctl stop soak',
    });
    expect(commandWhy('  # Why:  read the\n#   error counters\n\nethtool -S eth0\n# not this one')).toEqual({
      why: 'read the error counters',
      command: 'ethtool -S eth0\n# not this one',
    });
    // Without a leading comment there is no why; a #! line is none.
    expect(commandWhy('fly deploy # why: late')).toEqual({ why: null, command: 'fly deploy # why: late' });
    expect(commandWhy('#!/bin/sh\nfly deploy')).toEqual({ why: null, command: '#!/bin/sh\nfly deploy' });
    expect(commandWhy('# why:\nfly deploy')).toEqual({ why: null, command: 'fly deploy' });
  });

  it('is asked for by name of the key, with the line to add', () => {
    const text = commandWhyNeededText('destructive');
    expect(text).toContain(KEY_CATALOG['commands.destructive'].label);
    expect(text).toContain('# why:');
  });
});
