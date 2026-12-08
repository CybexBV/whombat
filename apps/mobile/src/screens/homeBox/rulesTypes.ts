/**
 * The contract's names for automations as the phone uses them, read off the shared client's hooks: the app keeps no
 * dependency of its own on the Home API contract.
 */
import type { HomeConnectionState } from '@whombat/client/home-box-app';
import type { HomeRulesAll, useHomeRule, useHomeRuleRuns } from '@whombat/client/home-box-app/react';

/** An automation as the lists carry it. */
export type RuleRow = HomeRulesAll['rules'][number];
/** An automation in full, as its page reads it. */
export type RuleDetail = NonNullable<ReturnType<typeof useHomeRule>['data']>;
/** One run with what it sent. */
export type RuleRun = NonNullable<ReturnType<typeof useHomeRuleRuns>['data']>['runs'][number];
/** The Home API a Home box speaks. */
export type HomeApiVersion = Extract<HomeConnectionState, { phase: 'open' }>['api'];
