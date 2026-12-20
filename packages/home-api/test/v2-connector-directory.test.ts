import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import {
  askerRefusal,
  ConnectorsDirectoryOutput,
  ConnectorsGuideInput,
  ConnectorsGuideOutput,
  HOME_API,
  HOME_CALLS,
  HOME_CONNECTOR_DIRECTORY_MINOR,
  readCall,
} from '../src/v2/index.js';

describe('the local connector directory and guide', () => {
  for (const call of ['connectors.directory', 'connectors.guide'] as const) {
    it(`${call} is only in an owner or admin session from 2.47`, () => {
      const { input, output } = CALL_EXAMPLES[call];
      expect(HOME_CONNECTOR_DIRECTORY_MINOR).toBe(47);
      expect(HOME_CALLS[call]).toMatchObject({ since: 47, need: 'admin', agents: false, screens: false });
      expect(readCall('home_box', call, input, 46, HOME_API.minor)).toMatchObject({
        ok: false,
        error: { code: 'unknown_call' },
      });
      expect(readCall('home_box', call, input, 47, HOME_API.minor).ok).toBe(true);
      for (const role of ['owner', 'admin'] as const)
        expect(askerRefusal(call, { who: 'person', role }, input)).toBeNull();
      expect(askerRefusal(call, { who: 'person', role: 'member' }, input)).toEqual({
        code: 'not_allowed',
        need: 'admin',
      });
      expect(HOME_CALLS[call].output.parse(output)).toEqual(output);
    });
  }

  it('accepts one specific bridge, never credentials, extra answers or a public address', () => {
    const start = CALL_EXAMPLES['connectors.guide'].input;
    const manual = { address: '10.0.0.30' };
    expect(ConnectorsGuideInput.parse({ ...start, target: manual })).toMatchObject({ target: manual });
    for (const target of [
      { address: '8.8.8.8' },
      {},
      { ...start.target, ...manual },
      { ...manual, password: 'no' },
    ])
      expect(ConnectorsGuideInput.safeParse({ ...start, target }).success).toBe(false);
    const { setup, revision } = CALL_EXAMPLES['connectors.guide'].output;
    for (const input of [
      { action: 'check', setup },
      { action: 'approve', setup, revision },
      { action: 'approve', setup, revision, understood: false },
      { action: 'check', setup, revision, address: manual.address },
      {
        action: 'finish',
        setup,
        revision,
        changes: [
          { device: 'lamp', room: null },
          { device: 'lamp', name: 'Lamp' },
        ],
      },
      { action: 'finish', setup, revision, changes: [{ device: 'lamp', voice: true }] },
    ])
      expect(ConnectorsGuideInput.safeParse(input).success).toBe(false);
  });

  it('rejects credentials in directory and setup answers', () => {
    const directory = CALL_EXAMPLES['connectors.directory'].output;
    const step = CALL_EXAMPLES['connectors.guide'].output;
    expect(
      ConnectorsDirectoryOutput.safeParse({
        ...directory,
        connections: [{ ...directory.connections[0], appKey: 'no' }],
      }).success,
    ).toBe(false);
    expect(
      ConnectorsGuideOutput.safeParse({ ...step, target: { ...step.target, appKey: 'no' } }).success,
    ).toBe(false);
  });
});
