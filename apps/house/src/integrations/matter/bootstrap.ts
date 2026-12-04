// Must be imported BEFORE any `@matter/main` module so matter.js initializes without taking over the
// house service process (no SIGINT/SIGTERM traps, no unhandled-error hooks, no process.exitCode writes,
// no argv/env/config.json parsing, and no default filesystem/file-storage installation).
import { config, NodeJsAlreadyInitializedError } from '@matter/nodejs/config';

try {
  config.trapProcessSignals = false;
  config.trapUnhandledErrors = false;
  config.setProcessExitCodeOnError = false;
  config.loadProcessArgv = false;
  config.loadProcessEnv = false;
  config.loadConfigFile = false;
  config.installFilesystem = false;
  config.initializeStorage = false;
} catch (err) {
  if (!(err instanceof NodeJsAlreadyInitializedError)) {
    throw err;
  }
}

export const MATTER_NODEJS_BOOTSTRAPPED = true;
