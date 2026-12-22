import type {
  EtsProjectCandidate,
  HomeMoveFileSource,
  KnxSetupDraft,
  KnxSetupIssue,
  KnxSetupRow,
  KnxSetupWords,
} from '@whombat/client/home-box-app';
import type { KnxSetup } from '@whombat/client/home-box-app/react';
import { FolderOpen, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Input } from '../../components/Input';
import { useWebI18n } from '../../i18n/provider';
import { Button, Card } from '../homeBox/householdParts';
import s from './HomeKnxSetup.module.css';

export interface KnxFields {
  k: KnxSetup;
  w: KnxSetupWords;
}

export function dataType(w: KnxSetupWords, dpt: string | null) {
  return dpt === '1.001' ? w.switch : dpt === '5.001' ? w.brightness : (dpt ?? '—');
}

export function roomLabel(room: KnxSetup['rooms'][number]) {
  return `${room.name} · ${room.floor}`;
}

/** Keep the picker inside the hook's session check. A cancel or a close also settles the pending read. */
export function ProjectButton({
  k,
  label,
}: {
  k: { busy: unknown; pickProject(pick: () => Promise<HomeMoveFileSource | null>): Promise<void> };
  label: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<((source: HomeMoveFileSource | null) => void) | null>(null);

  useEffect(() => {
    const field = input.current;
    function cancel() {
      pending.current?.(null);
      pending.current = null;
    }
    field?.addEventListener('cancel', cancel);
    return () => {
      field?.removeEventListener('cancel', cancel);
      cancel();
    };
  }, []);

  function pick(): Promise<HomeMoveFileSource | null> {
    return new Promise((resolve) => {
      const field = input.current;
      if (!field) return resolve(null);
      pending.current?.(null);
      pending.current = resolve;
      field.click();
    });
  }

  return (
    <>
      <Button icon={FolderOpen} disabled={!!k.busy} onClick={() => void k.pickProject(pick)}>
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        accept=".knxproj"
        aria-label={label}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          pending.current?.(
            file
              ? {
                  name: file.name,
                  size: file.size ?? null,
                  read: async (limit) => new Uint8Array(await file.slice(0, limit).arrayBuffer()),
                }
              : null,
          );
          pending.current = null;
        }}
      />
    </>
  );
}

export function LightEditor({ k, w, draft }: KnxFields & { draft: KnxSetupDraft }) {
  const editor = useRef<HTMLDivElement>(null);
  const guide = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    guide.current?.focus();
  }, []);
  const count = draft.rows.length;
  const previous = useRef(count);
  useEffect(() => {
    if (count !== previous.current) {
      editor.current?.querySelectorAll('fieldset')[count - 1]?.querySelector('input')?.focus();
    }
    previous.current = count;
  }, [count]);
  useEffect(() => {
    if (k.issues.length) editor.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
  }, [k.issues]);

  return (
    <Card title={draft.source === 'ets' ? w.source.ets : w.manual} level={3}>
      <div ref={editor} className={s.editor}>
        <p ref={guide} tabIndex={-1}>
          {draft.source === 'ets' ? w.ets.guide : w.addressHint}
        </p>
        <p className={s.hint}>{w.listen}</p>
        {draft.source === 'ets' && (
          <div className={s.bar}>
            <strong>{w.ets.groups}</strong>
            <span className={s.hint}>{w.ets.skipped(draft.skipped)}</span>
          </div>
        )}
        {draft.rows.map((row, index) => (
          <LightRow
            // biome-ignore lint/suspicious/noArrayIndexKey: The form addresses its controlled fields and errors by row number.
            key={index}
            k={k}
            w={w}
            draft={draft}
            row={row}
            index={index}
          />
        ))}
        <div className={s.bar}>
          {k.canAddRow && (
            <Button icon={Plus} disabled={!!k.busy} onClick={() => k.addRow()}>
              {w.addRow}
            </Button>
          )}
          <div className={s.actions}>
            <Button disabled={!!k.busy} onClick={() => k.cancelDraft()}>
              {w.cancel}
            </Button>
            <Button primary disabled={!!k.busy || !k.canMap} onClick={() => void k.previewAdd()}>
              {w.reviewAdd}
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

function LightRow({
  k,
  w,
  draft,
  row,
  index,
}: KnxFields & { draft: KnxSetupDraft; row: KnxSetupRow; index: number }) {
  const id = useId();
  const issues = k.issues.filter((issue) => issue.index === index);
  const has = (why: KnxSetupIssue['why']) => issues.some((issue) => issue.why === why);
  const edit = (patch: Partial<KnxSetupRow>) => k.editRow(index, patch);
  const label = `${w.light} ${index + 1}`;
  return (
    <fieldset className={s.light} aria-describedby={issues.length ? id : undefined} disabled={!!k.busy}>
      <legend>{label}</legend>
      <div className={s.fields}>
        <label className={s.field} htmlFor={`${id}-name`}>
          {w.name}
          <Input
            id={`${id}-name`}
            autoComplete="off"
            maxLength={80}
            value={row.name}
            invalid={has('name')}
            onChange={(event) => edit({ name: event.currentTarget.value })}
          />
        </label>
        <label className={s.field}>
          {w.room}
          <select
            value={row.room ?? ''}
            aria-invalid={has('unknown_room') || undefined}
            onChange={(event) => edit({ room: event.currentTarget.value || null })}
          >
            <option value="">{w.noRoom}</option>
            {k.rooms.map((room) => (
              <option key={room.id} value={room.id}>
                {roomLabel(room)}
              </option>
            ))}
          </select>
        </label>
        {draft.source === 'manual' ? (
          <label className={s.field}>
            {w.dpt}
            <select
              value={row.dpt ?? ''}
              aria-invalid={has('unsupported_dpt') || undefined}
              onChange={(event) => {
                const dpt = event.currentTarget.value;
                edit({ dpt: dpt === '1.001' || dpt === '5.001' ? dpt : null });
              }}
            >
              <option value="">{w.choose}</option>
              <option value="1.001">{w.switch}</option>
              <option value="5.001">{w.brightness}</option>
            </select>
          </label>
        ) : (
          <div className={s.field}>
            {w.dpt}
            <span>{dataType(w, row.dpt)}</span>
          </div>
        )}
      </div>
      {draft.source === 'ets' ? (
        <ProjectGroups key={draft.rows.length} w={w} candidates={draft.candidates} row={row} edit={edit} />
      ) : (
        <div className={s.pair}>
          <label className={s.field} htmlFor={`${id}-feedback`}>
            {w.feedback}
            <Input
              id={`${id}-feedback`}
              autoComplete="off"
              spellCheck={false}
              value={row.feedback}
              invalid={has('invalid_feedback') || has('missing_feedback') || has('same_address')}
              onChange={(event) => edit({ feedback: event.currentTarget.value })}
            />
          </label>
          <label className={s.field} htmlFor={`${id}-command`}>
            {w.command}
            <Input
              id={`${id}-command`}
              autoComplete="off"
              spellCheck={false}
              value={row.command}
              placeholder={w.noCommand}
              invalid={has('invalid_command') || has('same_address')}
              onChange={(event) => edit({ command: event.currentTarget.value })}
            />
          </label>
        </div>
      )}
      <div className={s.bar}>
        {issues.length > 0 && (
          <div className={s.problem} role="alert" id={id} tabIndex={-1}>
            {issues.map(({ why, address, device }) => {
              const name = k.status?.lights.find((light) => light.device === device)?.name ?? device;
              return (
                <div key={`${why}-${address}-${device}`}>
                  {w.issue[why]} {address && <span className={s.mono}>{address}</span>}
                  {name && ` · ${name}`}
                </div>
              );
            })}
          </div>
        )}
        <Button
          className={s.remove}
          label={`${w.removeRow} · ${label}`}
          icon={Trash2}
          onClick={() => k.removeRow(index)}
        >
          {w.removeRow}
        </Button>
      </div>
    </fieldset>
  );
}

const PAGE = 64;

/** A large project can have thousands of groups. Search all of them, but keep the choices in each
 * select short. A search must never make a selected address disappear or choose its replacement. */
function ProjectGroups({
  w,
  candidates,
  row,
  edit,
}: {
  w: KnxSetupWords;
  candidates: readonly EtsProjectCandidate[];
  row: KnxSetupRow;
  edit: (patch: Partial<KnxSetupRow>) => void;
}) {
  const { t } = useWebI18n();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const term = query.trim().toLowerCase();
  const matches = candidates.filter(
    (group) => !term || group.address.includes(term) || group.name?.toLowerCase().includes(term),
  );
  const commands = matches.filter((group) => group.dpt === row.dpt && group.address !== row.feedback);

  function options(groups: readonly EtsProjectCandidate[], chosen: string) {
    const visible = groups.slice(0, limit);
    const selected = chosen && candidates.find((group) => group.address === chosen);
    if (selected && !visible.includes(selected)) visible.unshift(selected);
    return visible.map((group) => {
      const reason = group.alreadyMapped ? w.ets.mapped : group.duplicate ? w.ets.duplicate : null;
      const text = [group.address, group.name, group.dpt, reason].filter(Boolean).join(' · ');
      return (
        <option key={candidates.indexOf(group)} value={group.address} disabled={!!reason}>
          {text}
        </option>
      );
    });
  }

  function search(value: string) {
    setQuery(value);
    setLimit(PAGE);
  }

  return (
    <>
      <div className={s.bar}>
        <Input
          type="search"
          autoComplete="off"
          aria-label={w.ets.search}
          placeholder={w.ets.search}
          value={query}
          onChange={(event) => search(event.currentTarget.value)}
        />
        <span className={s.hint} role="status">
          {!matches.length ? t('search.noResults') : `${Math.min(matches.length, limit)} / ${matches.length}`}
        </span>
        {matches.length > limit && (
          <Button onClick={() => setLimit(limit + PAGE)}>{t('common.showMore')}</Button>
        )}
      </div>
      <div className={s.pair}>
        <label className={s.field}>
          {w.feedback}
          <select
            value={row.feedback}
            onChange={(event) => {
              edit({ feedback: event.currentTarget.value });
              search('');
            }}
          >
            <option value="">{w.choose}</option>
            {options(matches, row.feedback)}
          </select>
        </label>
        <label className={s.field}>
          {w.command}
          <select
            value={row.command}
            disabled={!row.feedback}
            onChange={(event) => {
              edit({ command: event.currentTarget.value });
              search('');
            }}
          >
            <option value="">{w.noCommand}</option>
            {options(commands, row.command)}
          </select>
        </label>
      </div>
    </>
  );
}
