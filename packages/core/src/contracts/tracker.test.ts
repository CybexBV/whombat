/** Tracker reports through automations: tools, operations, samples and the key (0.69, CT-325). */
import { describe, expect, it } from 'vitest';
import { AUTOMATION_KEYS, AutomationGrant } from '../domain/automation.js';
import { AUTOMATION_ONLY_KEYS, KEY_CATALOG } from '../keys/catalog.js';
import { decide } from '../keys/engine.js';
import { ALL_KEY_OPTIONS, ALWAYS_ON_KEYS } from '../keys/grants.js';
import { automationEndpoints } from './automations.js';
import {
  FEEDBACK_ONLY_TOOL_NAMES,
  MCP_TOOLS,
  mcpRequiredKey,
  TRACKER_RUN_TOOL_NAMES,
  WHOMBAT_TOOL_NAMES,
} from './mcp.js';
import { TrackerUpdateBody } from './tracker.js';

const REPORT = '0190f3c2-7b1e-7c3a-9f00-123456789abc';
const REQUEST = '6c1d1f0e-9a3b-4c2d-8e7f-0a1b2c3d4e5f';

describe('the tools of a tracker run (TA-09, TA-10)', () => {
  it('reads the run’s report and the reporting organization, read-only and without a key', () => {
    for (const name of TRACKER_RUN_TOOL_NAMES) {
      expect(MCP_TOOLS[name], name).toMatchObject({ name, readOnly: true, requiredKey: null });
      expect(mcpRequiredKey(name, {}), name).toBeNull();
      expect(FEEDBACK_ONLY_TOOL_NAMES, name).not.toContain(name);
      expect(WHOMBAT_TOOL_NAMES, name).toContain(name);
    }
    expect(MCP_TOOLS.tracker_item.input.safeParse({ diagnostics: '../x' }).success).toBe(false);
    expect(MCP_TOOLS.tracker_read.input.safeParse({ path: '/v1/devices?limit=5' }).success).toBe(true);
    expect(MCP_TOOLS.tracker_read.input.safeParse({ path: 'https://evil.example/v1/x' }).success).toBe(false);
  });
});

describe('people act on the report (TA-14, TA-15)', () => {
  it('takes a reply and/or a status with the client’s request id; Not planned needs a reply', () => {
    expect(TrackerUpdateBody.parse({ requestId: REQUEST, status: 'in_progress' })).toEqual({
      requestId: REQUEST,
      status: 'in_progress',
    });
    expect(TrackerUpdateBody.safeParse({ requestId: REQUEST, message: 'We’re on it.' }).success).toBe(true);
    const problems = (body: unknown) => {
      const r = TrackerUpdateBody.safeParse(body);
      return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
    };
    expect(problems({ requestId: REQUEST })).toHaveLength(1);
    expect(problems({ requestId: REQUEST, status: 'not_planned' })).toEqual(['message']);
    expect(problems({ requestId: REQUEST, status: 'not_planned', message: 'Not for now.' })).toEqual([]);
    expect(problems({ requestId: REQUEST, status: 'available', message: 'Out now' })).toHaveLength(1);
    expect(problems({ requestId: 'again', message: 'Hi' })).toEqual(['requestId']);
  });
});

describe('trying it on a report (TA-19)', () => {
  it('runs a test on a report by its id, or on an issue by its number', () => {
    const body = automationEndpoints.runNow.body;
    expect(body.parse({ test: true, sample: { reportId: REPORT } }).sample).toEqual({ reportId: REPORT });
    expect(body.parse({ test: true, sample: { number: 7 } }).sample).toEqual({ number: 7 });
    expect(body.safeParse({ test: true, sample: { reportId: 'a report' } }).success).toBe(false);
  });
});

describe('the key “Update reports” (TA-12)', () => {
  it('is an automation key only automations hold, scoped to connections', () => {
    expect(AUTOMATION_KEYS).toContain('report.update');
    expect(KEY_CATALOG['report.update']).toMatchObject({ agentMaxTier: 'can', automationsOnly: true });
    expect(AUTOMATION_ONLY_KEYS).toEqual(['report.update', 'report.reply']);
    expect(ALWAYS_ON_KEYS).not.toContain('report.update');
    expect(ALL_KEY_OPTIONS.map((o) => o.keyId)).not.toContain('report.update');
    expect(
      AutomationGrant.parse({ keyId: 'report.update', tier: 'can', connections: ['con_trackerdev'] })
        .connections,
    ).toEqual(['con_trackerdev']);
    // The grant's connections are a scope the engine checks, as repos are for `pr.comment`.
    const automation = { id: 'prn_auto', kind: 'agent' as const };
    const grants = [
      {
        agentId: 'prn_auto',
        keyId: 'report.update' as const,
        tier: 'can' as const,
        scope: { connections: ['con_trackerdev'] },
      },
    ];
    expect(decide(automation, grants, 'report.update', { connection: 'con_trackerdev' }).outcome).toBe(
      'allow',
    );
    expect(decide(automation, grants, 'report.update', { connection: 'con_trackerprod' }).outcome).toBe(
      'deny',
    );
    expect(decide(automation, grants, 'report.update').outcome).toBe('deny');
    expect(decide(automation, [], 'report.update').outcome).toBe('deny');
  });
});
