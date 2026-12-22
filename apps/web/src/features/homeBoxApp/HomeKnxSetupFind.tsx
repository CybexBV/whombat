/** Two ways to an address without typing it: use the thing while Home listens, or pick it by name from ETS. */
import {
  fillWords,
  type KnxAddressField,
  knxDeviceName,
  knxFieldGroups,
  knxFieldName,
  knxFindAdvice,
  knxFirstSearch,
  knxHeardFits,
  knxHeardValue,
  knxUses,
  searchKnxGroups,
} from '@whombat/client/home-box-app';
import { useKnxSecondsLeft } from '@whombat/client/home-box-app/react';
import { Radio, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Input } from '../../components/Input';
import { Button, Notice, Sheet } from '../homeBox/householdParts';
import s from './HomeKnxSetup.module.css';
import d from './HomeKnxSetupDevices.module.css';
import type { KnxForm } from './HomeKnxSetupParts';

export function FindDialog({ k, w }: KnxForm) {
  const { finder } = k;
  const left = useKnxSecondsLeft(finder?.until ?? null);
  const row = finder ? k.draft?.rows[finder.target.index] : undefined;
  const over = finder?.state === 'ended' || finder?.state === 'failed';
  return (
    <Sheet
      open={!!finder}
      onClose={() => k.endFinder()}
      title={finder ? knxFieldName(k.draft, finder.target, w) : w.find.title}
      data="knx-find"
      actions={
        <>
          {finder && over && (
            <Button primary icon={RefreshCw} onClick={() => void k.find(finder.target)}>
              {w.find.again}
            </Button>
          )}
          <Button onClick={() => k.endFinder()}>{w.cancel}</Button>
        </>
      }
    >
      {finder && (
        <div className={d.finder}>
          <p>
            <strong>{knxFindAdvice(finder.target, w)}</strong>
          </p>
          <p className={s.hint}>{w.find.sub}</p>
          {finder.state === 'failed' ? (
            <Notice icon={Radio} tone="warn" role="alert">
              {w.find.failed}
            </Notice>
          ) : (
            // The count changes every second: seen, not read out each time.
            <p className={d.listening} data-on={!over || undefined} aria-live="off">
              {finder.state === 'starting' ? w.find.starting : over ? w.find.ended : w.find.left(left)}
            </p>
          )}
          <p role="status" className={finder.heard.length ? d.sr : s.hint}>
            {finder.heard[0]
              ? `${w.find.heard}: ${finder.heard[0].address}`
              : finder.state !== 'failed' && w.find.none}
          </p>
          <ul className={d.options}>
            {finder.heard.map((heard) => {
              const fits = knxHeardFits(heard, row, finder.target.at);
              const group = k.project?.groups.find((one) => one.address === heard.address);
              const user = knxDeviceName(k.status, heard.device);
              const value = fits ? knxHeardValue(heard, row, finder.target.at, w) : w.find.unfit;
              const facts = [
                fillWords(w.find.from, { address: heard.from }),
                w.find.times(heard.times),
                value,
              ];
              return (
                <li key={heard.address}>
                  <button
                    type="button"
                    className={d.option}
                    disabled={!fits}
                    onClick={() => k.pickHeard(heard, w)}
                  >
                    <strong>
                      <span className={s.mono}>{heard.address}</span>
                      {group?.name && ` ${group.name}`}
                    </strong>
                    <small className={s.hint}>{facts.filter(Boolean).join(' · ')}</small>
                    {user && <small className={s.hint}>{fillWords(w.find.used, { name: user })}</small>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

/** A large project has thousands of addresses: search them all, draw a page at a time. */
const PAGE = 50;

export function ProjectDialog({
  k,
  w,
  target,
  close,
}: KnxForm & { target: KnxAddressField | null; close: () => void }) {
  const row = target ? k.draft?.rows[target.index] : undefined;
  const at = target?.at ?? null;
  const all = k.project?.groups;
  const fits = useMemo(() => knxFieldGroups(all ?? [], row, at), [all, row, at]);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const name = row?.name ?? '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: each opening starts at the device's own name once.
  useEffect(() => {
    if (!target) return;
    setQuery(knxFirstSearch(fits, name));
    setLimit(PAGE);
  }, [target]);
  const uses = useMemo(() => knxUses(k.status, k.draft?.base?.device), [k.status, k.draft?.base]);
  const found = searchKnxGroups(fits, query);
  return (
    <Sheet
      open={!!target}
      onClose={close}
      title={target ? knxFieldName(k.draft, target, w) : w.ets.title}
      pinActions
      data="knx-project"
      actions={<Button onClick={close}>{w.cancel}</Button>}
    >
      {target &&
        (fits.length ? (
          <div className={d.finder}>
            <Input
              type="search"
              autoComplete="off"
              aria-label={w.ets.search}
              placeholder={w.ets.search}
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setLimit(PAGE);
              }}
            />
            <p role="status" className={s.hint}>
              {found.length ? w.ets.fits(found.length) : w.ets.noMatch}
            </p>
            <ul className={d.options}>
              {found.slice(0, limit).map((group, i) => {
                const user = uses(group.address)[0]?.device ?? null;
                const facts = [group.under.join(' › '), `DPT ${group.dpt}`].filter(Boolean).join(' · ');
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a project can hold one address twice.
                  <li key={`${group.address}-${i}`}>
                    <button
                      type="button"
                      className={d.option}
                      disabled={group.repeated}
                      onClick={() => {
                        k.pickGroup(target, group, w);
                        close();
                      }}
                    >
                      <strong>{group.name ?? w.ets.noName}</strong>
                      <small className={s.hint}>
                        <span className={s.mono}>{group.address}</span> · {facts}
                      </small>
                      {(group.repeated || user) && (
                        <small className={s.hint}>
                          {group.repeated
                            ? w.ets.repeated
                            : fillWords(w.ets.used, { name: knxDeviceName(k.status, user) ?? '' })}
                        </small>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {found.length > limit && <Button onClick={() => setLimit(limit + PAGE)}>{w.ets.more}</Button>}
          </div>
        ) : (
          <p>{w.ets.none}</p>
        ))}
    </Sheet>
  );
}
