/**
 * House settings → People for the household (docs/decisions/house-members.md): one row per member with what they may
 * do, the owner's note about the assistant, and each member's page: their House permissions, the tiles their For you
 * starts with, and their access to the assistant beside it (changed in Settings → People).
 */

import { membersWords } from '@whombat/client';
import {
  addHouseStartTile,
  formatHouseError,
  formatHouseMemberPermissions,
  formatHouseTechnicalName,
  HOUSE_PERMISSION_ORDER,
  type HouseForYouOptionKind,
  houseMembersWords,
  houseRefusal,
  houseStartOptions,
  houseStartTiles,
  sameHouseMemberPermissions,
  setHouseMemberPermission,
} from '@whombat/client/house';
import { useHouseDevicesPages, useHouseOverview, useHousePermissionsSet } from '@whombat/client/house/react';
import { HOUSE_FOR_YOU_MAX, type HouseMemberPermissionRow, type HouseTileRef } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './House.module.css';
import { sameDraft, useUnsavedChanges } from './settingsGuard';

const KIND_WORD = {
  room: 'house.kindRoom',
  light: 'house.kindLight',
  switch: 'house.kindSwitch',
  cover: 'house.kindCover',
  climate: 'house.kindClimate',
  door: 'house.kindDoor',
  technical: 'house.kindTechnical',
} as const satisfies Record<HouseForYouOptionKind, string>;

/** The members' rows under People in House settings, and the note about the assistant below them. */
export function HouseMemberRows({
  members,
  assistantName,
  onOpen,
}: {
  members: readonly HouseMemberPermissionRow[];
  assistantName: string;
  onOpen: (principalId: string) => void;
}) {
  const { t, tag: locale } = useWebI18n();
  if (members.length === 0) return null;
  const w = houseMembersWords(locale);
  return (
    <>
      {members.map((m) => (
        <div key={m.principalId} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{m.name}</b>
            <small>{formatHouseMemberPermissions(m.permissions, locale)}</small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              aria-label={`${t('house.forYouChange')}: ${m.name}`}
              onClick={() => onOpen(m.principalId)}
            >
              {t('house.forYouChange')}
            </button>
          </div>
        </div>
      ))}
      <p className={styles.hint}>{interpolate(w.note, { assistant: assistantName })}</p>
    </>
  );
}

/** One member's House: what they may do, what their For you starts with, and their access to the assistant. */
export function HouseMemberSubView({
  burrow,
  member,
  assistantName,
  onSaved,
  onError,
  onLeave,
}: {
  burrow: string;
  member: HouseMemberPermissionRow;
  assistantName: string;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
  onLeave: () => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseMembersWords(locale);
  const mw = membersWords(locale);
  const save = useHousePermissionsSet(burrow);
  const overview = useHouseOverview({ params: { burrow } }).data;
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const devices = useHouseDevicesPages(burrow, 'all', query, { enabled: adding });
  const [permissions, setPermissions] = useState(member.permissions);
  const [picked, setPicked] = useState<HouseTileRef[]>(() => [...member.defaultForYou]);
  useUnsavedChanges(
    !sameDraft({ permissions, picked }, { permissions: member.permissions, picked: member.defaultForYou }),
  );

  const technicalWord = t('house.technical');
  const technicalName = (overview && formatHouseTechnicalName(overview, locale)) ?? technicalWord;
  const parts = overview ?? { groups: [], doors: null, technical: null };
  const tiles = houseStartTiles(picked, parts, devices.devices);
  const options = adding
    ? houseStartOptions(picked, parts, devices.devices, {
        query,
        technicalNames: [technicalName, technicalWord],
      })
    : [];
  const changed =
    !sameHouseMemberPermissions(permissions, member.permissions) ||
    picked.length !== member.defaultForYou.length ||
    picked.some((r, i) => JSON.stringify(r) !== JSON.stringify(member.defaultForYou[i]));
  const access = mw.access[member.access];
  const tileLabel = (name: string | null, kind: string) =>
    name ?? (kind === 'technical' ? technicalName : w.editor.forYouDevice);
  const kindLabel = (kind: string, where: string | null) =>
    [kind in KIND_WORD ? t(KIND_WORD[kind as HouseForYouOptionKind]) : null, where]
      .filter(Boolean)
      .join(' · ');

  return (
    <>
      <h3>{interpolate(w.editor.title, { name: member.name })}</h3>
      {HOUSE_PERMISSION_ORDER.map((p) => {
        const row = w.editor.rows[p];
        return (
          <div key={p} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{row.label}</b>
              <small>{row.hint}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                role="switch"
                aria-checked={permissions[p]}
                aria-label={row.label}
                className={styles.sw}
                onClick={() => setPermissions((cur) => setHouseMemberPermission(cur, p, !cur[p]))}
              />
            </div>
          </div>
        );
      })}
      {!permissions.see ? <p className={styles.hint}>{w.editor.seeFirst}</p> : null}

      <h3>
        {w.editor.forYouTitle} ·{' '}
        {interpolate(w.editor.forYouCount, { count: picked.length, max: HOUSE_FOR_YOU_MAX })}
      </h3>
      {tiles.length === 0 ? <p className={styles.hint}>{w.editor.forYouEmpty}</p> : null}
      {tiles.map((tile) => {
        const label = tileLabel(tile.name, tile.kind);
        return (
          <div key={tile.key} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{label}</b>
              <small>{kindLabel(tile.kind, tile.where)}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                aria-label={interpolate(w.editor.forYouRemove, { name: label })}
                onClick={() =>
                  setPicked((cur) => cur.filter((r) => JSON.stringify(r) !== JSON.stringify(tile.ref)))
                }
              >
                {t('house.settings.remove')}
              </button>
            </div>
          </div>
        );
      })}
      {adding ? (
        <>
          <input
            type="search"
            className={styles.input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('house.pickSearch')}
            aria-label={t('house.pickSearch')}
          />
          {options.length === 0 && !devices.isFetching ? (
            <p className={styles.hint}>
              {query.trim() ? t('house.pickNoMatch', { query: query.trim() }) : t('house.pickEmpty')}
            </p>
          ) : (
            options.map((opt) => {
              const label = tileLabel(opt.name, opt.kind);
              return (
                <div key={opt.key} className={styles.ctl}>
                  <div className={styles.ctlTx}>
                    <b>{label}</b>
                    <small>{kindLabel(opt.kind, opt.where)}</small>
                  </div>
                  <div className={styles.ctlEnd}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      disabled={picked.length >= HOUSE_FOR_YOU_MAX}
                      aria-label={`${w.editor.forYouPick}: ${label}`}
                      onClick={() => setPicked((cur) => addHouseStartTile(cur, opt.ref))}
                    >
                      {w.editor.forYouPick}
                    </button>
                  </div>
                </div>
              );
            })
          )}
          {devices.hasMore ? (
            <div className={styles.fieldRow}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                onClick={devices.more}
                disabled={devices.isFetching}
              >
                {t('house.showMore')}
              </button>
            </div>
          ) : null}
        </>
      ) : picked.length < HOUSE_FOR_YOU_MAX ? (
        <div className={styles.fieldRow}>
          <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={() => setAdding(true)}>
            {w.editor.forYouAdd}
          </button>
        </div>
      ) : null}
      <p className={styles.hint}>{interpolate(w.editor.forYouHint, { name: member.name })}</p>

      <h3>{assistantName}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{access.label}</b>
          <small>
            {interpolate(access.hint, { assistant: assistantName })} {w.editor.accessWhere}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <AppLink href="/settings?tab=people" className={cx(styles.btn, styles.btnSm)} onClick={onLeave}>
            {w.editor.people}
          </AppLink>
        </div>
      </div>

      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={save.isPending || !changed}
          onClick={async () => {
            try {
              await save.mutateAsync({
                principalId: member.principalId,
                permissions,
                defaultForYou: picked,
              });
              onSaved(interpolate(w.editor.saved, { name: member.name }));
            } catch (err) {
              const refusal = houseRefusal(err);
              onError(formatHouseError(refusal?.code, locale, { reason: refusal?.reason }));
            }
          }}
        >
          {w.editor.save}
        </button>
      </div>
    </>
  );
}
