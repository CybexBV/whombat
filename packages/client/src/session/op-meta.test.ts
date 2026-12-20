import { type AnyEndpoint, api, TYPING_TTL_MS } from '@whombat/core/contracts';
import { CONNECT_ERROR_PARAM, managedGoogleRedirectPath } from '@whombat/core/domain';
import {
  API_OPERATIONS,
  EXPORT_READ_OPS,
  SECRET_API_OPS,
  SESSION_EXCLUDED_API_OPS,
  SESSION_OPERATIONS,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { MANAGED_GOOGLE_REDIRECT_PATH, withConnectError } from '../managed/google-return';
import {
  EPHEMERAL_SESSION_OPS,
  EXCLUDED_API_OPS,
  EXPORT_API_OPS,
  EXPORT_READ_API_OPS,
  EXPORT_TRANSFER_API_OPS,
  endpointOpName,
  READ_ONLY_SESSION_OPS,
  SECRET_OPS,
} from './op-meta';
import { apiOpName } from './op-names';

const sorted = (items: Iterable<string>) => [...new Set(items)].sort();

describe('boot operation metadata parity with protocol and contracts', () => {
  it('maps every API endpoint identically to apiOpName without importing the api barrel', () => {
    for (const [area, group] of Object.entries(
      api as unknown as Record<string, Record<string, AnyEndpoint>>,
    )) {
      for (const [action, ep] of Object.entries(group)) {
        expect(endpointOpName(ep)).toBe(`${area}.${action}`);
        expect(endpointOpName(ep)).toBe(apiOpName(ep));
      }
    }
  });

  it('matches excluded, export, export-read, secret, ephemeral, and read-only operation sets exactly', () => {
    expect(sorted(EXCLUDED_API_OPS)).toEqual(sorted(SESSION_EXCLUDED_API_OPS));
    expect(sorted(EXPORT_API_OPS)).toEqual(
      sorted([...API_OPERATIONS.values()].filter((s) => s.exportOp).map((s) => s.op)),
    );
    expect(sorted(EXPORT_TRANSFER_API_OPS)).toEqual(
      sorted([...API_OPERATIONS.values()].filter((s) => s.transfer === 'export').map((s) => s.op)),
    );
    expect(sorted(EXPORT_READ_API_OPS)).toEqual(sorted(EXPORT_READ_OPS));
    expect(sorted(SECRET_OPS)).toEqual(
      sorted([
        ...SECRET_API_OPS,
        ...[...SESSION_OPERATIONS.values()].filter((s) => s.secret).map((s) => s.op),
      ]),
    );
    expect(sorted(EPHEMERAL_SESSION_OPS)).toEqual(
      sorted([...SESSION_OPERATIONS.values()].filter((s) => s.ephemeral).map((s) => s.op)),
    );
    expect(sorted(READ_ONLY_SESSION_OPS)).toEqual(
      sorted([...SESSION_OPERATIONS.values()].filter((s) => !s.mutating).map((s) => s.op)),
    );
  });

  it('matches boot-mirrored constants from @whombat/core', () => {
    expect(TYPING_TTL_MS).toBe(6_000);
    expect(MANAGED_GOOGLE_REDIRECT_PATH).toBe(managedGoogleRedirectPath);
    expect(withConnectError('/settings', 'failed')).toBe(`/settings?${CONNECT_ERROR_PARAM}=failed`);
  });
});
