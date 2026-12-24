/**
 * What a connection runs on (connection-pages.md CP-08; connection-pages-web.md AP-1900…): Whombat finds it by the
 * connection's address; a person who may manage the connection picks a server or one of its guests when it can't (DHCP,
 * NAT), says it runs on nothing Whombat watches, or lets Whombat find it again (`connections.setRunsOn`). The servers
 * and their guests come from the hosts service, searchable by name or number (“CT 131”).
 */
import { type InfiniteData, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { runsOnChoices } from '@whombat/client';
import { hostErrorInfo } from '@whombat/client/hosts';
import { useHostsFleet } from '@whombat/client/hosts/react';
import { endpointKey } from '@whombat/client/query';
import { useSetRunsOn, useWhombat } from '@whombat/client/react';
import type { ThingPage } from '@whombat/core';
import { api, type SetRunsOnBody } from '@whombat/core/contracts';
import type { HostGuestPage } from '@whombat/core/domain';
import { Check } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Input } from '../../../components/Input';
import { Modal, ModalTitle } from '../../../components/Modal';
import { useToast } from '../../../components/Toast';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { pressWhenSeen } from '../../../lib/pressWhenSeen';
import things from '../Things.module.css';
import styles from './ThingPage.module.css';

export function RunsOnDialog({
  burrow,
  page,
  onClose,
}: {
  burrow: string;
  page: ThingPage;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const { client } = useWhombat();
  const toast = useToast();
  const findId = useId();
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const fleet = useHostsFleet({ params: { burrow }, query: {} });
  const q = query.trim().slice(0, 200);
  const guests = useInfiniteQuery<
    HostGuestPage,
    Error,
    InfiniteData<HostGuestPage, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [
      ...endpointKey(api.hosts.listGuests, {
        params: { burrow },
        query: { limit: 500, ...(q ? { q } : {}) },
      }),
      'pages',
    ],
    initialPageParam: undefined,
    placeholderData: keepPreviousData,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) => {
      const res = await client.request(api.hosts.listGuests, {
        params: { burrow },
        query: { limit: 500, ...(q ? { q } : {}), ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      });
      if (res.status !== 'ok') throw new Error(res.status === 'blocked' ? res.message : res.status);
      return res.data;
    },
  });
  const set = useSetRunsOn(burrow);
  const guestItems = useMemo(() => guests.data?.pages.flatMap((p) => p.guests) ?? [], [guests.data]);
  const choices = useMemo(
    () => runsOnChoices(fleet.data?.servers ?? [], guestItems, query),
    [fleet.data, guestItems, query],
  );
  const now = page.runsOn;
  const choose = async (body: SetRunsOnBody, said: (name: string | null) => string) => {
    if (!page.connectionId || set.isPending) return;
    setProblem(null);
    try {
      const result = await set.mutateAsync({ connectionId: page.connectionId, body });
      if (result.status !== 'ok') {
        setProblem(
          result.status === 'pending_approval' ? liveT('srv.thatNeedsAnApprovalFirst') : result.message,
        );
        return;
      }
      toast.show(said(result.data.runsOn?.name ?? null));
      onClose();
    } catch (err) {
      setProblem(hostErrorInfo(err, currentLocale()).message);
    }
  };
  const row = (
    key: string,
    selected: boolean,
    main: string,
    note: string | null,
    onClick: () => void,
    extra?: string,
  ) => (
    <li key={key}>
      <button
        type="button"
        className={cx(styles.pickRow, extra)}
        aria-pressed={selected}
        onClick={onClick}
        disabled={set.isPending}
      >
        <span className={styles.pickMain}>{main}</span>
        {note ? <span className={styles.pickNote}>{note}</span> : null}
        {selected ? <Icon icon={Check} size={15} label={liveT('srv.chosen')} /> : null}
      </button>
    </li>
  );
  const loading = (!fleet.data && !fleet.error) || (!guests.data && !guests.error) || guests.isFetching;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} width="md">
      <ModalTitle className={things.dialogTitle}>{t('things.runsOnTitle', { name: page.name })}</ModalTitle>
      <p className={things.dialogBody}>{t('things.runsOnBody')}</p>
      <label className={things.srOnly} htmlFor={findId}>
        {t('things.findServerOrGuest')}
      </label>
      <Input
        id={findId}
        type="search"
        size="md"
        autoComplete="off"
        placeholder={t('things.findServerOrGuest')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className={styles.pick} aria-label={t('things.serversAndGuests')} aria-busy={loading || undefined}>
        {query.trim()
          ? null
          : row(
              'auto',
              now?.how === 'address',
              liveT('srv.letWhombatFindIt'),
              liveT('srv.byItsAddress'),
              () =>
                void choose({ mode: 'auto' }, (name) =>
                  name
                    ? liveT('srv.whombatFoundNameOnName2', { name: page.name, name2: name })
                    : liveT('srv.whombatLooksForNameByIts', { name: page.name }),
                ),
            )}
        {query.trim()
          ? null
          : row(
              'none',
              false,
              liveT('srv.notOnAServerWhombatWatches'),
              null,
              () =>
                void choose({ mode: 'none' }, () =>
                  liveT('srv.nameIsntOnAServerWhombat', { name: page.name }),
                ),
            )}
        {choices.flatMap((s) => [
          row(
            `s:${s.server.serverId}`,
            now?.how === 'chosen' && now.serverId === s.server.serverId && !now.guestId,
            s.server.name,
            s.server.note,
            () =>
              void choose({ mode: 'chosen', serverId: s.server.serverId, guestId: null }, () =>
                liveT('srv.pageRunsOn', { name: page.name, server: s.server.label }),
              ),
            styles.pickServer,
          ),
          ...s.guests.map((g) =>
            row(
              `g:${g.guestId}`,
              now?.how === 'chosen' && now.guestId === g.guestId,
              g.name,
              g.note,
              () =>
                void choose({ mode: 'chosen', serverId: g.serverId, guestId: g.guestId }, () =>
                  liveT('srv.pageRunsOn', { name: page.name, server: g.label }),
                ),
              styles.pickGuest,
            ),
          ),
        ])}
        {guests.hasNextPage && !guests.isPlaceholderData ? (
          <li>
            <button
              ref={pressWhenSeen}
              type="button"
              className={cx(styles.pickRow, things.cardLink)}
              disabled={guests.isFetchingNextPage}
              onClick={() => void guests.fetchNextPage()}
            >
              {t('common.showMore')}
            </button>
          </li>
        ) : null}
        {query.trim() && !choices.length && !loading ? (
          <li className={styles.pickNote}>
            {liveT('srv.noServerOrGuestIsCalled')}
            {query.trim()}”.
          </li>
        ) : null}
      </ul>
      {now ? (
        <p className={styles.pickNote}>
          {now.how === 'address'
            ? liveT('srv.nowFoundByAddress', { name: now.name })
            : liveT('srv.nowChosenByPerson', { name: now.name })}
        </p>
      ) : null}
      {problem ? (
        <p className={things.error} role="alert">
          {problem}
        </p>
      ) : null}
      <div className={things.dialogActions}>
        <Button variant="secondary" onClick={onClose}>
          {liveT('srv.close')}
        </Button>
      </div>
    </Modal>
  );
}
