/**
 * The background tasks behind Home or Away, defined when the app's code loads (`index.ts`), before anything else runs:
 * a crossing or a renewal can start the app without a screen, and the phone runs the task it was given then. Each
 * loads the engine only when it runs.
 */
import { BackgroundTaskResult } from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { PRESENCE_GEOFENCE_TASK, PRESENCE_RENEW_TASK, presenceRegionEventOf } from './phone';

function runtime(): typeof import('./runtime') {
  return require('./runtime') as typeof import('./runtime');
}

export function definePresenceTasks(): void {
  if (TaskManager.isTaskDefined(PRESENCE_GEOFENCE_TASK)) return;
  TaskManager.defineTask(PRESENCE_GEOFENCE_TASK, async ({ data, error }) => {
    if (error) return;
    const event = presenceRegionEventOf(data);
    if (event)
      await runtime()
        .presenceEngine()
        .regionEvent(event)
        .catch(() => {});
  });
  TaskManager.defineTask(PRESENCE_RENEW_TASK, async () => {
    try {
      await runtime().presenceEngine().renew();
      return BackgroundTaskResult.Success;
    } catch {
      return BackgroundTaskResult.Failed;
    }
  });
}
