/** One of every error a call can get, for the examples and both sides' tests (`examples.ts`). */

import { ERROR_EXAMPLES as ERRORS_1 } from '../examples.js';
import { CONNECTOR_ERRORS } from './connectors-examples.js';
import { DASHBOARD_ERRORS } from './dashboards-examples.js';
import { DEVICE_SETUP_ERRORS } from './device-setup-examples.js';
import type { HomeErrorCode } from './errors.js';
import { MOVE_AI_ERRORS } from './move-ai-examples.js';
import { REMOTE_HELP_ERRORS } from './remote-help-examples.js';
import { RULE_CHECK_ERRORS } from './rule-checks-examples.js';
import { TARGET_FIXTURES } from './target-examples.js';

/** One of every reason a call gets no answer. */
export const ERROR_EXAMPLES = {
  not_linked: { code: 'not_linked' },
  unreachable: { code: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  unsupported_version: {
    code: 'unsupported_version',
    homeBox: { major: 2, minor: 0 },
    whoMustUpdate: 'whombat',
  },
  unknown_call: { code: 'unknown_call', call: 'lights.switch' },
  not_allowed: { code: 'not_allowed', need: 'owner' },
  not_found: { code: 'not_found', what: 'person' },
  invalid_input: { code: 'invalid_input', paths: ['person'] },
  job_off: { code: 'job_off', job: 'backups' },
  no_box_waiting: { code: 'no_box_waiting' },
  wrong_letters: { code: 'wrong_letters' },
  too_many_tries: { code: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  already_joined: { code: 'already_joined' },
  waiting_approval: { code: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  not_approved: { code: 'not_approved' },
  invite: { code: 'invite', problem: 'expired' },
  removed: { code: 'removed' },
  full: { code: 'full', what: 'people' },
  only_owner: { code: 'only_owner' },
  tunnel: { code: 'tunnel', problem: 'too_many' },
  expired: { code: 'expired' },
  busy: { code: 'busy', until: '2026-12-09T10:15:00+01:00' },
  home_assistant: { code: 'home_assistant', problem: 'refused' },
  too_big: { code: 'too_big' },
  import_source: { code: 'import_source', source: 'zip', problem: 'no_config' },
  wrong_recovery_code: { code: 'wrong_recovery_code' },
  paused: ERRORS_1.paused,
  out_of_range: ERRORS_1.out_of_range,
  not_controllable: ERRORS_1.not_controllable,
  not_confirmed: ERRORS_1.not_confirmed,
  migration: { code: 'migration', problem: 'control_first' },
  remote_help: REMOTE_HELP_ERRORS.linkOff,
  bring: { code: 'bring', problem: 'expired' },
  matter: DEVICE_SETUP_ERRORS.matter,
  connector: CONNECTOR_ERRORS.connector,
  conflict: DASHBOARD_ERRORS.conflict,
  rule_not_editable: RULE_CHECK_ERRORS.ruleNotEditable,
  check_needed: RULE_CHECK_ERRORS.checkNeeded,
  move_ai: MOVE_AI_ERRORS.moveAi,
  held: TARGET_FIXTURES.held,
  confirm_control: {
    code: 'confirm_control',
    value: 'reading-lamp.colour-temp',
    request: 'lamp_warmth_01',
    name: 'Reading lamp',
    setting: 'Colour temperature',
    range: { kind: 'number', min: 2200, max: 6500, step: 50, unit: 'K' },
    set: 3000,
    at: '2026-12-19T13:42:00Z',
    expires: '2026-12-19T13:42:30Z',
    review: 'bddee5b1-b0f2-4c57-ba74-3bfabc082de7',
    nextRequest: 'lamp_warmth_02',
  },
} as const satisfies { [C in HomeErrorCode]: { code: C; [field: string]: unknown } };
