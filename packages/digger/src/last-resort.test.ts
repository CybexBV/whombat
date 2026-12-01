import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { installLastResort } from './last-resort';
import { createCommandTool } from './tools/commands';
import { DELEGATE_ABORT_GRACE_MS } from './tools/delegate';

function setup() {
  const target = new EventEmitter();
  const logs: string[] = [];
  const shutdowns: number[] = [];
  const exits: number[] = [];
  const timers: (() => void)[] = [];
  installLastResort(target, {
    log: (msg) => logs.push(msg),
    shutdown: (code) => shutdowns.push(code),
    exit: (code) => exits.push(code),
    setTimer: (fn) => {
      timers.push(fn);
    },
  });
  return { target, logs, shutdowns, exits, timers };
}

describe('the engine’s last resort for an error nothing caught', () => {
  it('logs it, shuts down cleanly so its Claude processes end too, and exits for sure after a grace', () => {
    const { target, logs, shutdowns, exits, timers } = setup();
    target.emit('uncaughtException', new Error('write EPIPE'));
    expect(logs.join('\n')).toContain('write EPIPE');
    expect(shutdowns).toEqual([1]);
    expect(exits).toEqual([]);
    // Shutting down hung: the timer ends the process anyway.
    for (const fire of timers) fire();
    expect(exits).toEqual([1]);
  });

  it('treats a promise rejection nobody handled the same way, once', () => {
    const { target, logs, shutdowns } = setup();
    target.emit('unhandledRejection', new Error('socket hang up'));
    target.emit('uncaughtException', new Error('second'));
    expect(shutdowns).toEqual([1]);
    expect(logs.join('\n')).toContain('second');
  });

  it('gives the shutdown longer than a stopped command or delegate run gets to clean up', () => {
    const target = new EventEmitter();
    const waits: number[] = [];
    installLastResort(target, {
      log: () => {},
      shutdown: () => {},
      exit: () => {},
      setTimer: (_fn, ms) => {
        waits.push(ms);
      },
    });
    target.emit('uncaughtException', new Error('boom'));
    expect(waits[0]).toBeGreaterThan(createCommandTool().abortGraceMs ?? 0);
    expect(waits[0]).toBeGreaterThan(DELEGATE_ABORT_GRACE_MS);
  });
});
