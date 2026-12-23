/** A connection's devices by name, each a way to its own page. The first few, and the rest on request. */

import { Link } from '@tanstack/react-router';
import { useHomeDevices } from '@whombat/client/home-box/react';
import type { ConnectorDirectoryConnection } from '@whombat/client/home-box-app';
import { connectorDirectoryWords } from '@whombat/client/home-box-app';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Icon } from '../../../components/Icon';
import { useWebI18n } from '../../../i18n/provider';
import { homePath } from '../../homeBox/homeParts';
import { useHomeBoxHere } from '../context';
import s from './Connect.module.css';

const SHOWN = 4;

export function DeviceLinks({ row }: { row: ConnectorDirectoryConnection }) {
  const here = useHomeBoxHere();
  const { tag, t } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const [all, expand] = useState(false);
  if (!here) return null;
  const ids = row.deviceIds.slice(0, all ? undefined : SHOWN);
  return (
    <div className={s.devices}>
      {ids.length ? <Names ids={ids} cursors={[]} /> : null}
      {row.deviceIds.length > SHOWN ? (
        <button type="button" className={s.link} aria-expanded={all} onClick={() => expand(!all)}>
          {t(all ? 'homeSettings.fewer' : 'homeSettings.more')}
        </button>
      ) : null}
      {row.devices > row.deviceIds.length ? (
        <Link to={`${here.base}/devices` as never} className={s.link}>
          {w.deviceList}
        </Link>
      ) : null}
    </div>
  );
}

/** The Devices reads the app already has, page after page until every name is there. */
function Names({ ids, cursors }: { ids: string[]; cursors: string[] }) {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const after = cursors.at(-1);
  const read = useHomeDevices(here?.api ?? null, { limit: 200, ...(after && { after }) });
  if (!here) return null;
  if (!read.data)
    return read.isError ? (
      <button type="button" className={s.link} onClick={() => void read.refetch()}>
        {w.refresh}
      </button>
    ) : null;
  const { rows, next } = read.data;
  const names = rows.filter((r) => ids.includes(r.id));
  const missing = ids.filter((id) => !names.some((r) => r.id === id));
  return (
    <>
      {names.map((d) => (
        <Link
          key={d.id}
          to={homePath({ kind: 'device', device: d.id }, here.base).to as never}
          className={s.device}
        >
          <span>
            {d.name}
            {d.roomName ? <span className={s.mut}> · {d.roomName}</span> : null}
          </span>
          <Icon icon={ChevronRight} size={15} />
        </Link>
      ))}
      {missing.length && next && !cursors.includes(next) ? (
        <Names ids={missing} cursors={[...cursors, next]} />
      ) : null}
    </>
  );
}
