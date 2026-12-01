/**
 * While the app asks for the microphone. On Android the question is a screen of its own, so the app pauses until it
 * is answered, and React Native reports that pause as going to the background. That pause is not the person leaving
 * the app, so it must not end the recording that is about to start. Pure, so the tests can read it.
 */
export interface PermissionPause {
  /** Runs the question; going to the background meanwhile doesn't count. */
  ask<T>(question: () => Promise<T>): Promise<T>;
  /** Whether going to the background now stops a recording. */
  interrupts(): boolean;
}

export function createPermissionPause(): PermissionPause {
  let asking = 0;
  return {
    async ask(question) {
      asking += 1;
      try {
        return await question();
      } finally {
        asking -= 1;
      }
    },
    interrupts: () => asking === 0,
  };
}
