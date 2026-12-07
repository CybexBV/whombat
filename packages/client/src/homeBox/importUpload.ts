/**
 * Bring in from a zip (docs/decisions/home.md): the zip of Home Assistant's configuration goes to this Whombat first,
 * which answers with the upload's id for `import.preview` (`{ kind: 'upload', upload }`). The upload itself is the
 * server side's (`./upload`, `uploadHomeImport`); the pages reach it only through `HomeBoxApi.uploadImport`, so they
 * don't change when it does.
 */
import type { ApplianceSession, ChunkSource, UploadStreamOptions } from '../session/types';
import { HomeBoxError } from './index';

/** Sends the zip through this Whombat's session and answers with the upload's id. */
export async function sendHomeImportZip(
  _session: ApplianceSession,
  _source: ChunkSource,
  _options: UploadStreamOptions = {},
): Promise<{ upload: string }> {
  // Until `./upload` lands this Whombat takes no zip, which the page says as it says any older Whombat. Then this is:
  // return uploadHomeImport(_session, _source, _options);
  throw new HomeBoxError({ code: 'unknown_call', call: 'import.upload' });
}
