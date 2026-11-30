/**
 * An org's plan at control (its entitlement), set through control's operator API. Scenarios use it to start, end and
 * restore a box's Whombat Link without waiting for a real subscription.
 */
import { readFileSync } from 'node:fs';
import { controlApi } from '../scenario-kit/cloud.ts';
import type { EnvState } from './env.ts';

export interface EntitlementChange {
  state: 'trialing' | 'active' | 'past_due' | 'grace' | 'cancelled';
  plan?: string;
  devicesAllowed?: number;
  /** Epoch seconds; for a manual trial its end. */
  currentPeriodEnd?: number | null;
  limits?: { connectors?: number | null };
  selfInstall?: boolean;
}

/** `PUT /v1/operator/orgs/:org/entitlement` (absent fields keep the org's current values). */
export function setEntitlement(state: EnvState, org: string, change: EntitlementChange): Promise<unknown> {
  if (!state.control) throw new Error('no control in this environment');
  return controlApi(state.control.adminUrl, 'PUT', `/v1/operator/orgs/${org}/entitlement`, {
    token: readFileSync(state.control.operatorTokenFile, 'utf8').trim(),
    body: change,
  });
}
