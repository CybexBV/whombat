/**
 * Bring in from Home Assistant's folder through the person's own Whombat, in React (Home API 2.19; docs/decisions/home.md
 * HOM-275): which Home Assistants the person's Whombats read over SSH (their `ha.candidates`, asked as the move asks
 * them), and Read: the Whombat reads the folder into a zip, the app hands it to the Home box (`import.preview` from
 * `{kind: 'zip'}`, its bytes after the call) and the Home box answers what it would bring in. Bring in N devices then
 * goes on as from the Home box's own connection (`import.commit` with the preview's id).
 */
import { useMutation } from '@tanstack/react-query';
import { sha256Hex } from '@whombat/core/audit';
import type { ImportPreview } from '@whombat/home-api/v2';
import { useMemo, useState } from 'react';
import { HomeBoxV2Error, HomeHaFolderError } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { type HomeFolderChoice, type HomeFolderStage, homeBringInFolderChoices } from './bringInFolder';
import { type HomeMigrateWhombat, useHomeHaCandidates } from './migrateReact';

/**
 * The folder choices of the person's Whombats for this Home box (`boxHa`: the address of the Home Assistant the Home
 * box reads itself, which comes first), and Read for one of them, with where it is while it goes (`stage`).
 */
export function useHomeBringInFolder(
  app: HomeAppApi | null,
  whombats: readonly HomeMigrateWhombat[],
  boxHa: string | null,
  options: { enabled?: boolean; locale?: string | null } = {},
) {
  const enabled = options.enabled ?? true;
  const readers = useMemo(() => whombats.filter((w) => w.folder), [whombats]);
  const asked = useHomeHaCandidates(readers, enabled && readers.length > 0);
  const choices = useMemo(
    () =>
      homeBringInFolderChoices(
        asked.answers.map((a) => ({ ...a, reads: true })),
        boxHa,
        options.locale,
      ),
    [asked.answers, boxHa, options.locale],
  );
  const [stage, setStage] = useState<HomeFolderStage | null>(null);
  const read = useMutation<ImportPreview, unknown, Pick<HomeFolderChoice, 'device' | 'connection'>>({
    mutationFn: async ({ device, connection }) => {
      const whombat = readers.find((w) => w.device === device);
      if (!whombat?.folder) throw new HomeHaFolderError('no_server');
      if (!app?.callWithBytes)
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      setStage({ step: 'reading' });
      const zip = await whombat.folder(connection);
      setStage({ step: 'sending', sent: 0 });
      return app.callWithBytes(
        'import.preview',
        { from: { kind: 'zip', bytes: zip.byteLength, sha256: sha256Hex(zip) } },
        zip,
        (sent, total) =>
          setStage(sent >= total ? { step: 'previewing' } : { step: 'sending', sent: sent / total }),
      ) as Promise<ImportPreview>;
    },
    onSettled: () => setStage(null),
  });
  return { choices, testing: asked.testing, again: asked.again, read, stage };
}
