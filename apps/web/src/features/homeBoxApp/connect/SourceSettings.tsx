/** The addresses Home reads: one maker's, or all of them together. */
import { HOME_SOURCE_MAKERS, homeBoxSettingsRows } from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import { type ConnectorDirectoryAction, connectorDirectoryWords } from '@whombat/client/home-box-app';
import { CircleAlert } from 'lucide-react';
import { useWebI18n } from '../../../i18n/provider';
import hb from '../../homeBox/HomeBox.module.css';
import { SourcesRow } from '../../homeBox/HomeBoxSetup';
import type { HomeBoxHere } from '../context';
import { useHomeMoveSourcesNote } from '../HomeMigrateParts';
import s from './Connect.module.css';
import { Busy, Button, Note } from './frame';

export function SourceSettings({
  here,
  maker,
  refresh,
}: {
  here: HomeBoxHere;
  maker: Extract<ConnectorDirectoryAction, { kind: 'sources' }>['maker'];
  refresh: () => void;
}) {
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const settings = useHomeBoxSettings(here.api, true);
  const move = useHomeMoveSourcesNote(here);
  const rows = settings.data && homeBoxSettingsRows(settings.data, { locale: tag }, move.spoken);
  if (!rows)
    return settings.isError ? (
      <>
        <Note icon={CircleAlert} tone="warn" role="alert">
          {w.access.failed}
        </Note>
        <div className={s.actions}>
          <Button onClick={() => void settings.refetch()}>{w.refresh}</Button>
        </div>
      </>
    ) : (
      <Busy>{w.access.loading}</Busy>
    );
  return (
    <dl className={hb.rows}>
      <SourcesRow
        maker={HOME_SOURCE_MAKERS.find((m) => m === maker) ?? null}
        saved={refresh}
        reads={rows.reads}
        readsNote={move.note ?? rows.readsNote}
      />
    </dl>
  );
}
