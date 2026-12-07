/**
 * Bring in from a zip (docs/decisions/home.md): an owner's zip of Home Assistant's configuration goes to the Whombat as
 * a `home-import` upload (session minor 106, `HOME_IMPORT_UPLOAD_MINOR`), with no reservation and never resumed. The
 * Whombat keeps it for half an hour and answers its id, which `import.preview` names as
 * `{from: {kind: 'upload', upload}}`; Bring in reads it once and the Whombat deletes it.
 */
import { ImportUploadId } from '@whombat/home-api';
import { HomeImportUploadOutput } from '@whombat/protocol/session';
import type { z } from 'zod';
import {
  type ApplianceSession,
  type ChunkSource,
  StreamError,
  type UploadStreamOptions,
} from '../session/types';

/**
 * Sends the zip to the Whombat and answers the upload's id. A refusal is a `StreamError` (the box's reason, `too_big`
 * or `busy`, in its details); an answer that isn't an upload's id is an `integrity` one.
 */
export async function uploadHomeImport(
  session: Pick<ApplianceSession, 'upload'>,
  input: { burrow: string; file: ChunkSource },
  options: UploadStreamOptions = {},
): Promise<{ upload: z.infer<typeof ImportUploadId> }> {
  const output = await session.upload({ type: 'home-import', burrow: input.burrow }, input.file, options);
  const parsed = HomeImportUploadOutput.safeParse(output);
  const id = parsed.success ? ImportUploadId.safeParse(parsed.data.upload) : null;
  if (!id?.success) throw new StreamError('integrity', 'The Whombat’s answer wasn’t an upload.');
  return { upload: id.data };
}
