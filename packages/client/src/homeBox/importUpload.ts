/**
 * Bring in from a zip (docs/decisions/home.md): the zip of Home Assistant's configuration goes to this Whombat first,
 * which answers with the upload's id for `import.preview` (`{ kind: 'upload', upload }`), through `./upload`'s
 * `uploadHomeImport`; the pages reach it only through `HomeBoxApi.uploadImport`.
 */
import type { ApplianceSession, ChunkSource, UploadStreamOptions } from '../session/types';
import { uploadHomeImport } from './upload';

/** Sends the zip through this Whombat's session, for the burrow (its slug) Bring in is open in, and answers its id. */
export function sendHomeImportZip(
  session: ApplianceSession,
  input: { burrow: string; file: ChunkSource },
  options: UploadStreamOptions = {},
): Promise<{ upload: string }> {
  return uploadHomeImport(session, input, options);
}
