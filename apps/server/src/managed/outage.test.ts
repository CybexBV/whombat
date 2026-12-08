import { describe, expect, it } from 'vitest';
import { ManagerCallError, managerUnreachable } from './ports';
import { relayUnreachable } from './session/relay-client';

describe('server outage classification', () => {
  it('only a manager or relay that can’t be reached is an outage; a refusal stays an error', () => {
    const control = new ManagerCallError(
      '/v1/runtime/ticket',
      503,
      'unavailable',
      'manager /v1/runtime/ticket: 503 {"error":{"code":"unavailable","message":"control unavailable: control HTTP 502"}}',
    );
    expect(managerUnreachable(control)).toBe(true);
    expect(
      managerUnreachable(
        new ManagerCallError('/v1/runtime/feedback/pull', 0, 'unreachable', 'connect ENOENT'),
      ),
    ).toBe(true);
    expect(managerUnreachable(new ManagerCallError('/v1/runtime/ticket', 403, 'forbidden', 'refused'))).toBe(
      false,
    );
    expect(managerUnreachable(new Error('manager /v1/runtime/ticket: not JSON'))).toBe(false);
    expect(relayUnreachable(new Error('Unexpected server response: 502'))).toBe(true);
    expect(relayUnreachable(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))).toBe(
      true,
    );
    expect(relayUnreachable(new Error('Unexpected server response: 401'))).toBe(false);
    expect(relayUnreachable(new Error('Invalid WebSocket frame'))).toBe(false);
  });
});
