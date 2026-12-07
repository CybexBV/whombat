/**
 * Set up Compare (docs/decisions/home.md): which Home Assistant entity Compare checks each value against, for owners.
 * Each value with its id and maker, the entity as typed (in mono), the Home box's suggestion with “Use it”, all the
 * suggestions at once, page after page; the changes are saved 200 at a time. Home Assistant is only read.
 */

import {
  formatHomeMaker,
  type HomeMappingDraft,
  type HomeViewOptions,
  homeBoxErrorText,
  homeMappingBatches,
  homeMappingChanges,
  homeMappingCounts,
  homeMappingRowView,
  homeMappingSuggestions,
  homeMappingUseAll,
  homeSetupWords,
  MAKERS,
  type Maker,
  type MappingRow,
} from '@whombat/client/home-box';
import { useHomeCompareMap, useHomeMapping } from '@whombat/client/home-box/react';
import { type ReactNode, useRef, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/words';
import styles from './HomeSection.module.css';
import s from './HomeSetup.module.css';
import { BackLink, Problem, problemText, Template, type Words } from './homeParts';

export function CompareSetupPage({
  owner,
  o,
  w,
  banner,
}: {
  owner: boolean;
  o: HomeViewOptions;
  w: Words;
  banner: ReactNode;
}) {
  const t = useLocaleWords(homeSetupWords).mapping;
  return (
    <>
      <BackLink target={{ kind: 'tab', tab: 'compare' }} label={t.back} />
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{t.title}</h1>
      </div>
      <p className={styles.sub}>{t.lead}</p>
      {owner ? (
        <Mapping o={o} w={w} banner={banner} />
      ) : (
        <div className={styles.body}>
          {banner}
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{w.errors.ownersOnly}</span>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

function Mapping({ o, w, banner }: { o: HomeViewOptions; w: Words; banner: ReactNode }) {
  const { homeBox } = useAppServices();
  const t = useLocaleWords(homeSetupWords).mapping;
  const toast = useToast();
  const [maker, setMaker] = useState<Maker | undefined>(undefined);
  const [unmapped, setUnmapped] = useState(false);
  const [draft, setDraft] = useState<HomeMappingDraft>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const q = useHomeMapping(homeBox, { ...(maker ? { maker } : {}), unmapped });
  const save = useHomeCompareMap(homeBox);
  // Every row seen under any filter, so a change made before switching filters is still saved.
  const seen = useRef(new Map<string, MappingRow>());
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  for (const row of rows) seen.current.set(row.value, row);
  const first = q.data?.pages[0];
  const changes = homeMappingChanges([...seen.current.values()], draft);
  const count = changes.map.length;
  const suggestions = homeMappingSuggestions(rows, draft);
  const typedAny = Object.keys(draft).length > 0;
  const allLabel = t.useAll(suggestions);

  const saveAll = async () => {
    if (!count || changes.invalid || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      let last: { mapped: number; unmapped: number } | null = null;
      for (const batch of homeMappingBatches(changes.map)) last = await save.mutateAsync(batch);
      setDraft({});
      if (last)
        toast.show(
          t.saved.replace('{mapped}', String(last.mapped)).replace('{unmapped}', String(last.unmapped)),
        );
    } catch (error) {
      setProblem(homeBoxErrorText(error, o));
    } finally {
      setSaving(false);
    }
  };

  const chip = (label: string, pressed: boolean, onClick: () => void, key: string) => (
    <button key={key} type="button" className={styles.filter} aria-pressed={pressed} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <>
      {first ? <p className={s.counts}>{homeMappingCounts(first, o)}</p> : null}
      <div className={styles.body}>
        {banner}
        {/* biome-ignore lint/a11y/useSemanticElements: a group of filter buttons, not a fieldset of a form */}
        <div className={styles.filters} role="group" aria-label={t.filters}>
          {chip(
            t.all,
            !unmapped && !maker,
            () => {
              setUnmapped(false);
              setMaker(undefined);
            },
            'all',
          )}
          {chip(t.unmapped, unmapped, () => setUnmapped((was) => !was), 'unmapped')}
          {MAKERS.map((m) =>
            chip(
              formatHomeMaker(m, o.locale),
              maker === m,
              () => setMaker((was) => (was === m ? undefined : m)),
              m,
            ),
          )}
        </div>
        {q.isError && !q.data ? (
          <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />
        ) : q.data ? (
          <section className={styles.card} data-home-mapping="">
            {rows.length === 0 ? (
              <div className={styles.notice}>
                <span>{t.empty}</span>
              </div>
            ) : (
              <>
                <div className={s.mapHead} aria-hidden="true">
                  <span>{t.colValue}</span>
                  <span>{t.colEntity}</span>
                </div>
                {rows.map((row) => (
                  <MappingRowView
                    key={row.value}
                    row={row}
                    draft={draft}
                    o={o}
                    onChange={(entity) => setDraft((was) => ({ ...was, [row.value]: entity }))}
                  />
                ))}
              </>
            )}
            {suggestions > 0 || q.hasNextPage ? (
              <div className={s.mapFoot}>
                {suggestions > 0 ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small)}
                    onClick={() => setDraft((was) => homeMappingUseAll(rows, was))}
                    data-home-mapping-use-all=""
                  >
                    {allLabel}
                  </button>
                ) : null}
                {q.hasNextPage ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small, styles.ghost)}
                    disabled={q.isFetchingNextPage}
                    onClick={() => void q.fetchNextPage()}
                  >
                    {t.more}
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
        {problem ? (
          <section className={styles.card}>
            <div className={styles.notice}>
              <span role="alert">{problem}</span>
            </div>
          </section>
        ) : null}
        {typedAny ? (
          <div className={s.saveBar} data-home-mapping-save="">
            <button
              type="button"
              className={cx(styles.btn, s.primary)}
              disabled={!count || changes.invalid > 0 || saving}
              onClick={() => void saveAll()}
            >
              {saving ? t.saving : t.save(count)}
            </button>
            <button
              type="button"
              className={styles.btn}
              disabled={saving}
              onClick={() => {
                setDraft({});
                setProblem(null);
              }}
            >
              {t.undo}
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

function MappingRowView({
  row,
  draft,
  o,
  onChange,
}: {
  row: MappingRow;
  draft: HomeMappingDraft;
  o: HomeViewOptions;
  onChange: (entity: string) => void;
}) {
  const t = useLocaleWords(homeSetupWords).mapping;
  const v = homeMappingRowView(row, draft, o);
  const problemId = `map-${row.value}-problem`;
  return (
    <div className={cx(s.mapRow, v.changed && s.changed)} data-home-mapping-row={row.value}>
      <div className={s.mapName}>
        <b>{v.name}</b>
        <small>
          <code>{v.value}</code>
          <span>{v.maker}</span>
          {v.fromBringIn ? <span className={s.tag}>{v.fromBringIn}</span> : null}
        </small>
      </div>
      <div className={s.field}>
        <input
          className={cx(s.input, s.monoInput)}
          value={v.entity}
          placeholder={t.entityPlaceholder}
          aria-label={t.entityLabel.replace('{name}', v.name)}
          aria-invalid={v.problem ? true : undefined}
          aria-describedby={v.problem ? problemId : undefined}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        {v.problem ? (
          <p className={s.problem} id={problemId}>
            {v.problem}
          </p>
        ) : null}
        {v.suggested ? (
          <div className={s.suggest}>
            <span>
              <Template text={t.suggested} name="entity" value={<code>{v.suggested}</code>} />
            </span>
            <button
              type="button"
              className={s.linkBtn}
              aria-label={t.useItLabel.replace('{entity}', v.suggested).replace('{name}', v.name)}
              onClick={() => onChange(v.suggested ?? '')}
            >
              {t.useIt}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
