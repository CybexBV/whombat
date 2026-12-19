/**
 * Time passed on this device, for what the app keeps only in memory while it runs (how long ago Home's answer came).
 * Read from the device's steady clock (`performance.now()`, in browsers and React Native alike), which a step of the
 * wall clock (a correction, or a person setting the time) never moves. Only the difference between two readings in one
 * run of the app means anything: never a time of day, and never kept, cached or sent. Where the device has no steady
 * clock it reads the wall clock, as before.
 */
export function elapsedNow(): number {
  const steady = globalThis.performance as Performance | undefined;
  return typeof steady?.now === 'function' ? steady.now() : Date.now();
}
