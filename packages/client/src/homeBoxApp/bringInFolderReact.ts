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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  /** The read under way: stopping it (Cancel, another choice, leaving the page) stops the Whombat's read and the send. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const read = useMutation<ImportPreview, unknown, Pick<HomeFolderChoice, 'device' | 'connection'>>({
    mutationFn: async ({ device, connection }) => {
      running.current?.abort();
      const run = new AbortController();
      running.current = run;
      const { signal } = run;
      // Only the read under way says where it is.
      const say = (next: HomeFolderStage) => {
        if (!signal.aborted) setStage(next);
      };
      try {
        const whombat = readers.find((w) => w.device === device);
        if (!whombat?.folder) throw new HomeHaFolderError('no_server');
        if (!app?.callWithBytes)
          throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
        say({ step: 'reading' });
        const zip = await whombat.folder(connection, signal);
        if (signal.aborted) throw new HomeHaFolderError('failed');
        say({ step: 'sending', sent: 0 });
        return (await app.callWithBytes(
          'import.preview',
          { from: { kind: 'zip', bytes: zip.byteLength, sha256: sha256Hex(zip) } },
          zip,
          (sent, total) =>
            say(
              sent >= total || total <= 0 ? { step: 'previewing' } : { step: 'sending', sent: sent / total },
            ),
          signal,
        )) as ImportPreview;
      } finally {
        if (running.current === run) {
          running.current = null;
          setStage(null);
        }
      }
    },
  });
  const { reset } = read;
  /** Stops the read under way, if any, and forgets its answer. */
  const stop = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setStage(null);
    reset();
  }, [reset]);
  return { choices, testing: asked.testing, again: asked.again, read, stage, stop };
}
