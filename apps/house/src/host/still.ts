/**
 * A camera's still picture from an integration instance, checked before it goes over the socket: it comes within the
 * time given or not at all, and one that is too big or not a picture is left out (the server then shows none).
 */
import type { IntegrationInstance } from '../integrations/integration.js';
import { errorText, settleWithin, TIMED_OUT } from './context.js';
import type { HouseLogger } from './helpers.js';

/** A still picture larger than this (well under the socket's line cap once in base64) is left out. */
const STILL_MAX_BYTES = 8 * 1024 * 1024;

export async function readInstanceStill(
  instance: IntegrationInstance,
  params: { instanceId: string; deviceKey: string; capabilityKey: string },
  timeoutMs: number,
  log: HouseLogger,
): Promise<{ contentType: string; bytesBase64: string } | null> {
  const stillFn = instance.still;
  if (!stillFn) return null;
  try {
    const got = await settleWithin(
      Promise.resolve().then(() => stillFn.call(instance, params.deviceKey, params.capabilityKey)),
      timeoutMs,
    );
    if (got === TIMED_OUT || !got) return null;
    if (
      typeof got.contentType !== 'string' ||
      got.contentType.length === 0 ||
      got.contentType.length > 80 ||
      !(got.bytes instanceof Uint8Array) ||
      got.bytes.byteLength > STILL_MAX_BYTES
    ) {
      log.warn('integration still picture left out', { instanceId: params.instanceId });
      return null;
    }
    return {
      contentType: got.contentType,
      bytesBase64: Buffer.from(got.bytes.buffer, got.bytes.byteOffset, got.bytes.byteLength).toString(
        'base64',
      ),
    };
  } catch (err) {
    log.warn('integration still picture failed', { instanceId: params.instanceId, err: errorText(err) });
    return null;
  }
}
