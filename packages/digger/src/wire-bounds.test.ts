import { DIGGER_TOOL_OUTPUT_MAX, DiggerTurnEvent } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { fitTurnEvent } from './wire-bounds';

const accepted = (events: DiggerTurnEvent[]) => events.every((e) => DiggerTurnEvent.safeParse(e).success);

describe('turn events fitted to what the runner accepts', () => {
  it('leaves an event that fits as it is', () => {
    const event: DiggerTurnEvent = {
      type: 'tool_call',
      name: 'read_file',
      input: { path: 'a.txt' },
      id: 'c1',
    };
    expect(fitTurnEvent(event)).toEqual({ events: [event], trimmed: false });
  });

  it('keeps a result’s status and small details when it has too many fields, and the end of its output', () => {
    const structured: Record<string, unknown> = { status: 'ok' };
    for (let i = 0; i < 300; i++) structured[`k${i}`] = i;
    const output = `start${'x'.repeat(DIGGER_TOOL_OUTPUT_MAX)}end`;
    const { events, trimmed } = fitTurnEvent({
      type: 'tool_result',
      name: 'execute_code',
      ok: true,
      outcome: { output, structured, exitCode: 0 },
    });
    expect(trimmed).toBe(true);
    expect(accepted(events)).toBe(true);
    const result = events[0];
    expect(result?.type === 'tool_result' && result.outcome?.structured?.status).toBe('ok');
    expect(result?.type === 'tool_result' && result.outcome?.output?.endsWith('end')).toBe(true);
    expect(result?.type === 'tool_result' && result.outcome?.exitCode).toBe(0);
  });

  it('keeps the mark that the books are in view on a result cut down to its essentials', () => {
    const { events, trimmed } = fitTurnEvent({
      type: 'tool_result',
      id: 'c1',
      name: 'read_file',
      ok: true,
      // An output that isn't text can't be trimmed into shape: the result keeps only what matters.
      outcome: { output: 42 as unknown as string, financeTurn: true },
    });
    expect(trimmed).toBe(true);
    expect(accepted(events)).toBe(true);
    expect(events).toEqual([
      { type: 'tool_result', id: 'c1', name: 'read_file', ok: true, outcome: { financeTurn: true } },
    ]);
  });

  it('shortens a long permission reason, an empty error message and too many paths', () => {
    const fitted = [
      fitTurnEvent({ type: 'permission', tool: 'terminal', allowed: false, reason: 'r'.repeat(5_000) }),
      fitTurnEvent({ type: 'error', message: '', retryable: true }),
      fitTurnEvent({
        type: 'tool_call',
        name: 'patch',
        input: {},
        paths: Array.from({ length: 400 }, (_, i) => `f${i}.ts`),
      }),
    ].flatMap((f) => f.events);
    expect(accepted(fitted)).toBe(true);
    expect(fitted[2]?.type === 'tool_call' && fitted[2].paths?.[0]).toBe('f0.ts');
  });

  it('keeps the answer of a final event whose figures don’t fit, and drops a reading the runner can’t take', () => {
    const final = fitTurnEvent({
      type: 'final',
      text: 'All done.',
      usage: { inputTokens: -5, outputTokens: 10 },
      model: 'm'.repeat(5_000),
    } as DiggerTurnEvent);
    expect(final.events).toEqual([{ type: 'final', text: 'All done.' }]);

    const reading = fitTurnEvent({ type: 'timing', phase: 'ready', atMs: -1 } as DiggerTurnEvent);
    expect(reading).toEqual({ events: [], trimmed: true });
  });
});
