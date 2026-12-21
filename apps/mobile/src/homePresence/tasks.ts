/**
 * The background task behind who's home, defined when the app's code loads (`index.ts`), before anything else runs: a
 * crossing can start the app without a screen, and the phone runs the task it was given then. It loads the engine only
 * when it runs.
 */
import * as TaskManager from 'expo-task-manager';
import { HOME_GEOFENCE_TASK, HOME_LIVE_TASK, homeGeofenceEventOf } from './phone';

export function defineHomePresenceTasks(): void {
  if (!TaskManager.isTaskDefined(HOME_LIVE_TASK)) {
    TaskManager.defineTask(HOME_LIVE_TASK, async ({ data, error }) => {
      const { liveUpdate } = await import('./live');
      await liveUpdate(error ? null : data).catch(() => {});
    });
  }
  if (TaskManager.isTaskDefined(HOME_GEOFENCE_TASK)) return;
  TaskManager.defineTask(HOME_GEOFENCE_TASK, async ({ data, error }) => {
    if (error) return;
    const event = homeGeofenceEventOf(data);
    if (!event) return;
    const { homeGeofence } = require('./runtime') as typeof import('./runtime');
    await homeGeofence()
      .crossing(event.identifier, event.crossing)
      .catch(() => {});
  });
}
