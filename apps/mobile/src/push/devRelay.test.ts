import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { devRelayToken } from './registration';

// Exercise the CLI handler without a server, a file or a device.
const relay = vi.hoisted(() => ({
  handle: vi.fn<(request: EventEmitter, response: object) => void>(),
  spawn: vi.fn((_command: string, _args: string[]) => ({ status: 0 })),
  log: vi.fn(),
}));
vi.mock('node:http', () => ({
  createServer(handler: (request: EventEmitter, response: object) => void) {
    relay.handle.mockImplementation(handler);
    return { listen: vi.fn() };
  },
}));
vi.mock('node:child_process', () => ({ spawnSync: relay.spawn }));
vi.mock('node:fs', () => ({ appendFileSync: relay.log }));

it('sends each generic push only to its matching debug receiver and logs no message content', async () => {
  const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
  const argv = process.argv;
  try {
    process.argv = ['node', 'push.mjs', 'fcm', '--log', 'unused.jsonl'];
    const script = '../../scripts/push.mjs';
    await import(script);
    const data = { kind: 'generic', ref: 'private-ref', body: 'private-preview', clear: '1' };
    const send = (token: string, restricted?: string) => {
      const req = Object.assign(new EventEmitter(), {
        method: 'POST',
        url: '/v1/projects/test/messages:send',
      });
      const res = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
      relay.handle(req, res);
      req.emit(
        'data',
        JSON.stringify({ message: { token, data, android: { restricted_package_name: restricted } } }),
      );
      req.emit('end');
      return res.writeHead.mock.calls[0]?.[0];
    };
    const home = devRelayToken('private-device', 'home');
    const work = devRelayToken('private-device', 'whombat');
    expect(send(home, 'com.whombat.mobile')).toBe(404);
    expect(send(work, 'com.whombat.home')).toBe(404);
    expect(send(work, 'other.package')).toBe(404);
    expect(send('real-token')).toBe(404);
    expect(send('dev-relay:home-')).toBe(404);
    expect(send(home, 'com.whombat.home')).toBe(200);
    expect(send(work)).toBe(200);
    expect(send(home)).toBe(200);
    await vi.waitFor(() => expect(relay.spawn).toHaveBeenCalledTimes(3));
    const targets = ['com.whombat.home', 'com.whombat.mobile', 'com.whombat.home'];
    for (const [i, [, args]] of relay.spawn.mock.calls.entries()) {
      expect(args[args.indexOf('-n') + 1]).toBe(`${targets[i]}/com.whombat.live.DebugPushReceiver`);
      expect(args.at(-2)).toBe('data64');
      expect(JSON.parse(Buffer.from(args.at(-1) ?? '', 'base64').toString())).toEqual(data);
    }
    expect(relay.log.mock.calls.map(([, line]) => JSON.parse(line).target)).toEqual(targets);
    expect(JSON.stringify([consoleLog.mock.calls, relay.log.mock.calls])).not.toContain('private-');
  } finally {
    process.argv = argv;
    consoleLog.mockRestore();
  }
});
