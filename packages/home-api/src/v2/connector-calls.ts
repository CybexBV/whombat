/** Call permissions and versions for device connectors and the builder. */
import { z } from 'zod';
import { ConnectorId } from '../common.js';
import { connectorsBuildStartNeed } from './build-reference.js';
import {
  BuilderLearningSetInput,
  BuilderSignin,
  BuilderSigninRef,
  BuilderSigninStartInput,
  BuilderSigninSubmitInput,
  BuilderStatus,
} from './builder.js';
import { type HomeCallSpec, read } from './call-spec.js';
import {
  ConnectorsDirectoryInput,
  ConnectorsDirectoryOutput,
  HOME_CONNECTOR_DIRECTORY_MINOR,
} from './connector-directory.js';
import { ConnectorsGuideInput, ConnectorsGuideOutput } from './connector-guide.js';
import {
  ConnectorsRepairInput,
  ConnectorsRepairOutput,
  connectorsRepairNeed,
  HOME_CONNECTOR_REPAIR_MINOR,
} from './connector-repair.js';
import {
  Build,
  ConnectorRow,
  ConnectorSetup,
  ConnectorsBuildCancelInput,
  ConnectorsBuildStartInput,
  ConnectorsEnableInput,
  ConnectorsInstallInput,
  ConnectorsList,
  ConnectorsPermissionSetInput,
  ConnectorsRemoveInput,
  ConnectorsRemoveOutput,
  ConnectorsSetupStepInput,
  ConnectorsSharePreview,
  ConnectorsShareSendInput,
  ConnectorsShareSent,
  HOME_CONNECTORS_MINOR,
} from './connectors.js';

const admin = { need: 'admin' as const };
const owner = { need: 'owner' as const };
const CONNECTORS = HOME_CONNECTORS_MINOR;

export const CONNECTOR_CALL_SPECS = {
  /*
   * From 2.9, device connectors and the builder that learns them (`connectors.ts`, `builder.ts`): owners and admins
   * add, learn, enable and remove; sharing, the "Let Home learn devices" switch and the AI sign-in are the owner's.
   */
  connectors: { ...read(z.strictObject({}), ConnectorsList), ...admin, since: CONNECTORS },
  'connectors.install': {
    ...read(ConnectorsInstallInput, ConnectorSetup),
    ...admin,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'connectors.setup.step': {
    ...read(ConnectorsSetupStepInput, ConnectorSetup),
    ...admin,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'connectors.build.start': {
    ...read(ConnectorsBuildStartInput, Build),
    ...admin,
    needFor: connectorsBuildStartNeed,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'connectors.build.cancel': {
    ...read(ConnectorsBuildCancelInput, Build),
    ...admin,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'connectors.enable': {
    ...read(ConnectorsEnableInput, ConnectorSetup),
    ...admin,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'connectors.permission.set': {
    ...read(ConnectorsPermissionSetInput, ConnectorRow),
    ...admin,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'connectors.remove': {
    ...read(ConnectorsRemoveInput, ConnectorsRemoveOutput),
    ...admin,
    changes: 'home_records',
    since: CONNECTORS,
  },
  /* From 2.21, repairing and rolling back a connector built on this Home box (`connector-repair.ts`). */
  'connectors.repair': {
    ...read(ConnectorsRepairInput, ConnectorsRepairOutput),
    ...admin,
    needFor: connectorsRepairNeed,
    changes: 'home_records',
    since: HOME_CONNECTOR_REPAIR_MINOR,
  },
  'connectors.share.preview': {
    ...read(z.strictObject({ connector: ConnectorId }), ConnectorsSharePreview),
    ...owner,
    since: CONNECTORS,
  },
  'connectors.share.send': {
    ...read(ConnectorsShareSendInput, ConnectorsShareSent),
    ...owner,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'builder.status': { ...read(z.strictObject({}), BuilderStatus), ...admin, since: CONNECTORS },
  'builder.learning.set': {
    ...read(BuilderLearningSetInput, BuilderStatus),
    ...owner,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'builder.signin.start': {
    ...read(BuilderSigninStartInput, BuilderSignin),
    ...owner,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'builder.signin.submit': {
    ...read(BuilderSigninSubmitInput, BuilderSignin),
    ...owner,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'builder.signin.status': { ...read(BuilderSigninRef, BuilderSignin), ...owner, since: CONNECTORS },
  'builder.signin.cancel': {
    ...read(BuilderSigninRef, BuilderSignin),
    ...owner,
    changes: 'home_records',
    since: CONNECTORS,
  },
  'builder.signout': {
    ...read(z.strictObject({}), BuilderStatus),
    ...owner,
    changes: 'home_records',
    since: CONNECTORS,
  },
} as const satisfies Record<string, HomeCallSpec>;

export const CONNECTOR_SETUP_CALL_SPECS = {
  'connectors.directory': {
    ...read(ConnectorsDirectoryInput, ConnectorsDirectoryOutput),
    ...admin,
    since: HOME_CONNECTOR_DIRECTORY_MINOR,
  },
  'connectors.guide': {
    ...read(ConnectorsGuideInput, ConnectorsGuideOutput),
    ...admin,
    changes: 'home_records',
    since: HOME_CONNECTOR_DIRECTORY_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
