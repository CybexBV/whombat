/**
 * Bring in from Home Assistant's folder through the person's own Whombat, in React (Home API 2.19; docs/decisions/home.md
 * HOM-275): which Home Assistants the person's Whombats read over SSH (their `ha.candidates`, asked as the move asks
 * them), and Read: the Whombat reads the folder into a zip, the app hands it to the Home box (`import.preview` from
 * `{kind: 'zip'}`, its bytes after the call) and the Home box answers what it would bring in. Bring in N devices then
 * goes on as from the Home box's own connection (`import.commit` with the preview's id). From Home API 2.22 a choice of
 * the exact Home Assistant the Home box reads makes one preview of both (`combineLive`); when that can't go, `retry`
 * says which one source still can, and `live` reads the Home box's connection alone.
 */
import { useMutation } from '@tanstack/react-query';
import { sha256Hex } from '@whombat/core/audit';
import type { ImportPreview } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error, HomeHaFolderError } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  type HomeFolderBox,
  type HomeFolderChoice,
  type HomeFolderStage,
  homeBringInFolderChoices,
  homeFolderCombinedRetry,
} from './bringInFolder';
import { type HomeMigrateWhombat, useHomeHaCandidates } from './migrateReact';

/**
 * The folder choices of the person's Whombats for this Home box (`boxHa`: the address of the Home Assistant the Home
 * box reads itself, which comes first), and Read for one of them, with where it is while it goes (`stage`).
 */
export function useHomeBringInFolder(
  app: HomeAppApi | null,
  whombats: readonly HomeMigrateWhombat[],
  boxHa: string | null,
  options: {
    enabled?: boolean;
    locale?: string | null;
    /**
     * The Home box's own connection where it reads both sources in one preview: only at Home API 2.22 or later
     * (`homeMoveInSpoken`) and with a connection that works. Without it every read is the folder alone, as before.
     */
    combine?: HomeFolderBox | null;
  } = {},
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
        options.combine,
      ),
    [asked.answers, boxHa, options.locale, options.combine],
  );
  const [stage, setStage] = useState<HomeFolderStage | null>(null);
  /** Whether the last read asked for both sources, so a failure of it offers the one source that can still go. */
  const [readBoth, setReadBoth] = useState(false);
  /** The read under way: stopping it (Cancel, another choice, leaving the page) stops the Whombat's read and the send. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  /**
   * Read a choice's folder: with the Home box's connection too where the choice `combines` (2.22, the same Home
   * Assistant), else the folder alone. `combines: false` reads the folder alone all the same (after `retry` said so).
   */
  const read = useMutation<
    ImportPreview,
    unknown,
    Pick<HomeFolderChoice, 'device' | 'connection'> & { combines?: boolean }
  >({
    mutationFn: async ({ device, connection, combines }) => {
      running.current?.abort();
      const run = new AbortController();
      running.current = run;
      const both = combines === true;
      setReadBoth(both);
      const { signal } = run;
      // Only the read under way says where it is.
      const say = (next: HomeFolderStage) => {
        if (!signal.aborted) setStage(next);
      };
      try {
        if (both && !choices.find((c) => c.device === device && c.connection === connection)?.combines)
          throw new HomeHaFolderError('no_server');
        const whombat = readers.find((w) => w.device === device);
        if (!whombat?.folder) throw new HomeHaFolderError('no_server');
        if (!app?.callWithBytes)
          throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
        say({ step: 'reading' });
        const zip = await whombat.folder(connection, signal);
        if (signal.aborted) throw new HomeHaFolderError('failed');
        say({ step: 'sending', sent: 0 });
        const result = (await app.callWithBytes(
          'import.preview',
          {
            from: {
              kind: 'zip',
              bytes: zip.byteLength,
              sha256: sha256Hex(zip),
              ...(both ? { combineLive: true } : {}),
            },
          },
          zip,
          (sent, total) =>
            say(
              sent >= total || total <= 0 ? { step: 'previewing' } : { step: 'sending', sent: sent / total },
            ),
          signal,
        )) as ImportPreview;
        // A downgraded or changed endpoint must never turn a combined preview into a silent folder-only one.
        if (both && !(result.sources?.live && result.sources.files)) throw new HomeHaFolderError('failed');
        return result;
      } finally {
        if (running.current === run) {
          running.current = null;
          setStage(null);
        }
      }
    },
  });
  /** The Home box's own connection alone (`import.preview` from it): the retry when the folder isn't its Home Assistant. */
  const live = useMutation<ImportPreview, unknown, void>({
    mutationFn: async () => {
      if (!app) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return (await app.call('import.preview', { from: { kind: 'home_assistant' } })) as ImportPreview;
    },
  });
  const { reset } = read;
  const resetLive = live.reset;
  /** Stops the read under way, if any, and forgets its answer. */
  const stop = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setStage(null);
    reset();
    resetLive();
  }, [reset, resetLive]);
  /** After a read of both sources failed: which one source can still be read, else null. */
  const retry = readBoth && read.error ? homeFolderCombinedRetry(read.error) : null;
  return { choices, testing: asked.testing, again: asked.again, read, stage, stop, live, retry };
}
