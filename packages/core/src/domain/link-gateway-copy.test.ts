import { describe, expect, it } from 'vitest';
import examples from '../../../../appliance/network/linkgateway/peer/testdata/control-messages.json' with {
  type: 'json',
};
import { LinkGatewayStatus } from './link-gateway.js';
import {
  LINK_GATEWAY_COPY_MAX_BYTES,
  LinkGatewayCopyState,
  linkGatewayCopyState,
  linkGatewayRestorePlan,
  parseLinkGatewaySettingsCopy,
} from './link-gateway-copy.js';

function paired() {
  const example = examples.valid.find((m) => m.kind === 'reply' && m.op === 'status');
  const status = LinkGatewayStatus.parse(example?.message);
  const report = status.phone.report;
  if (!report) throw new Error('Missing example report');
  return { status, report };
}

const saved = {
  version: 1,
  battery: { care: true, limit_percent: 80 },
  switches: { silent: true, reduce_wakes: true, mute_media: false },
  budget_mb: 2048,
};

describe('portable Link Gateway preferences', () => {
  it('round trips only known preferences, with no identity, approvals or enablement', () => {
    const { status, report } = paired();
    status.adb = { enabled: true, state: 'ready', idle: true, session: 'closed', remaining_s: 0 };
    report.last_action = { action: 'switches', id: '0123456789abcdef', state: 'done', age_s: 30 };
    const state = LinkGatewayCopyState.parse(linkGatewayCopyState(status));
    expect(state.copy).toStrictEqual(saved);
    expect(parseLinkGatewaySettingsCopy(JSON.stringify(state.copy))).toEqual(saved);
    expect(linkGatewayRestorePlan(saved, state)).toEqual({ changes: [], skipped: [] });
  });

  it('omits unsupported, unsettled or manually changed preferences in both directions', () => {
    const { status, report } = paired();
    report.battery.care = 'unavailable';
    delete report.battery.care_limit_percent;
    report.switches = { silent: 'changed', reduce_wakes: 'unavailable', mute_media: 'pending' };
    const state = linkGatewayCopyState(status);
    expect(state?.copy).toStrictEqual({ version: 1, budget_mb: 2048 });
    expect(linkGatewayRestorePlan(saved, state)).toEqual({
      changes: [],
      skipped: ['battery', 'silent', 'reduce_wakes', 'mute_media'],
    });
  });

  it('refuses malformed, oversized and empty files or any unrecognised key, even within preferences', () => {
    for (const text of ['{', 'null', '[]', ' '.repeat(LINK_GATEWAY_COPY_MAX_BYTES) + JSON.stringify(saved)])
      expect(parseLinkGatewaySettingsCopy(text)).toBeNull();
    const state = linkGatewayCopyState(paired().status);
    for (const invalid of [
      { version: 1 },
      { ...saved, version: 2 },
      { ...saved, enabled: true },
      { ...saved, permission: true },
      { ...saved, secret: 'example' },
      { ...saved, adb: { enabled: true } },
      { ...saved, battery: { care: true } },
      { ...saved, battery: { care: false, limit_percent: 75 } },
      { ...saved, battery: { care: true, limit_percent: 83 } },
      { ...saved, switches: { silent: true, action: 'phone_reboot' } },
      { ...saved, switches: { silent: 'false' } },
      { ...saved, budget_mb: 1000001 },
    ]) {
      expect(parseLinkGatewaySettingsCopy(JSON.stringify(invalid))).toBeNull();
      expect(linkGatewayRestorePlan(invalid, state)).toBeNull();
    }
  });

  it('never restores without current pairing, an idle line and a free backup route', () => {
    const { status, report } = paired();
    expect(linkGatewayCopyState({ ...status, lease: { state: 'none' } })).toBeNull();
    expect(linkGatewayCopyState({ ...status, usb: { state: 'waiting' } })).toBeNull();
    expect(linkGatewayCopyState({ ...status, phone: { state: 'wrong_key' } })).toBeNull();
    for (const age_s of [undefined, 16])
      expect(linkGatewayCopyState({ ...status, phone: { ...status.phone, age_s } })).toBeNull();
    const plan = () => linkGatewayRestorePlan({ version: 1, budget_mb: null }, linkGatewayCopyState(status));
    for (const line of ['unknown', 'texting', 'ringing', 'call'] as const) {
      report.link.line = line;
      expect(plan()).toBeNull();
    }
    report.link.line = 'idle';
    status.failover.state = 'active';
    expect(plan()).toBeNull();
    status.failover.state = 'standby';
    report.guard.held = true;
    expect(plan()).toBeNull();
    report.guard.held = false;
    status.adb = { enabled: true, state: 'ready', idle: false, session: 'closed', remaining_s: 0 };
    expect(plan()).toBeNull();
    delete status.adb.idle;
    expect(plan()).toBeNull();
    status.adb.idle = true;
    status.adb.session = 'connected';
    expect(plan()).toBeNull();
    delete status.adb;
    report.last_action = { action: 'switches', id: '0123456789abcdef', state: 'running', age_s: 1 };
    expect(plan()).toBeNull();
  });

  it('waits for the separate debugging session even with fixed checks off', () => {
    const { status } = paired();
    for (const session of ['waiting', 'connected'] as const) {
      status.adb = { enabled: false, state: 'off', session, remaining_s: 30 };
      expect(linkGatewayCopyState(status)?.canRestore).toBe(false);
    }
  });

  it('proposes only changed presses and uses the saved limit even when care is off', () => {
    const { status, report } = paired();
    report.battery.care = 'off';
    delete report.battery.care_limit_percent;
    report.switches.mute_media = 'applied';
    status.failover = {
      ...status.failover,
      enabled: false,
      state: 'off',
      readiness: 'disabled',
      budget_mb: null,
    };
    expect(
      linkGatewayRestorePlan(
        { ...saved, battery: { care: true, limit_percent: 65 } },
        linkGatewayCopyState(status),
      ),
    ).toEqual({
      changes: [
        { action: 'charge_limit', target: 'limit', value: 65 },
        { action: 'switches', target: 'mute_media', value: false },
        { action: 'setting', target: 'budget', value: 2048 },
      ],
      skipped: [],
    });
    const copy = linkGatewayCopyState(status)?.copy;
    expect(linkGatewayRestorePlan(copy, linkGatewayCopyState(paired().status))?.changes).toEqual([
      { action: 'charge_limit', target: 'care', value: false },
      { action: 'switches', target: 'mute_media', value: true },
      { action: 'setting', target: 'budget', value: 'none' },
    ]);
  });

  it('skips an unoffered budget or care without the helper, leaving absent preferences alone', () => {
    const { status, report } = paired();
    report.gateway.root = false;
    expect(
      linkGatewayRestorePlan(
        { version: 1, battery: { care: false }, budget_mb: 333 },
        linkGatewayCopyState(status),
      ),
    ).toEqual({
      changes: [],
      skipped: ['battery', 'budget_mb'],
    });
  });
});
