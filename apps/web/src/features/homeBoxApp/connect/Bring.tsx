/**
 * Connections coming along from the person's own Whombat, as they happen: the one passkey, how each is getting on, what
 * came with its Undo, and what still needs a step with the way there. The same on the assistant's page, on a connector's
 * own page and in the notice when Home opens.
 */
import { useNavigate } from '@tanstack/react-router';
import { type BringRowView, type BringWay, connectorStory } from '@whombat/client/home-box-app';
import type { BringAlongHook } from '@whombat/client/home-box-app/react';
import { Check, CircleAlert, KeyRound, LoaderCircle, Undo2, Users } from 'lucide-react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useHouseholdOptions } from '../../homeBox/householdParts';
import { useHomeBoxHere } from '../context';
import { afterPlace } from './After';
import b from './Bring.module.css';
import { logoOfFamily } from './bring';
import s from './Connect.module.css';
import { Busy, Button, LinkButton, Note } from './frame';
import { LogoTile } from './LogoTile';

export type OpenBringWay = (way: BringWay, family: string) => void;
/** What each of the three hooks gives of the run. */
export type BringRunHook = Pick<
  BringAlongHook,
  | 'w'
  | 'phase'
  | 'prompt'
  | 'problem'
  | 'rows'
  | 'groups'
  | 'done'
  | 'busy'
  | 'canUndoAll'
  | 'touch'
  | 'cancel'
  | 'undo'
  | 'undoAll'
  | 'again'
  | 'close'
>;

/** `brief`: in a notice above a page, only what still asks something of the person once all of it had its turn. */
export function BringRun({
  bring,
  open,
  brief = false,
}: {
  bring: BringRunHook;
  open: OpenBringWay;
  brief?: boolean;
}) {
  const { w, phase, problem, rows, groups } = bring;
  const pictures = usePictures();
  // What holds up more than one connection, such as a passkey that is too new, is said once above them.
  const waits = rows.filter((r) => r.line && (r.tone === 'step' || r.tone === 'bad'));
  const [first] = waits;
  const shared =
    first && waits.every((r) => r.line === first.line) && holds(groups, waits) > 1 ? first.line : null;
  const views = new Map(rows.map((r) => [r.key, r.line === shared ? { ...r, line: null } : r]));
  const again = rows.some((r) => r.again);
  const settled = phase === 'idle' || phase === 'done';
  const shown =
    brief && settled
      ? groups.filter(
          (g) => pictures(g.directory) || g.all.some(({ item }) => views.get(item.key)?.tone !== 'good'),
        )
      : groups;
  return (
    <div className={s.part} data-connect-bring={phase}>
      <BringTouch bring={bring} />
      {problem ? (
        <Note icon={CircleAlert} tone="warn" role="alert" data="bring-problem">
          {problem}
        </Note>
      ) : null}
      {bring.done ? (
        <p role="status" className={s.soft}>
          {bring.done}
        </p>
      ) : null}
      {shared ? (
        <Note icon={CircleAlert} tone="warn" data="bring-shared">
          {shared}
        </Note>
      ) : null}
      {shown.length ? (
        <ul className={s.lines}>
          {shown.map((group) => (
            <li key={group.connection} className={b.group} data-connect-brought={group.family}>
              <LogoTile logo={logoOfFamily(group.directory)} size={40} />
              <div className={b.body}>
                {group.all.length > 1 && !same(group.all.map(({ item }) => views.get(item.key))) ? (
                  <h3 className={s.h3}>{group.title}</h3>
                ) : null}
                {alike(
                  group.all.map(({ item }) => views.get(item.key)),
                  group.title,
                ).map((row, _, all) => (
                  <Row
                    key={row.key}
                    row={row}
                    small={all.length > 1}
                    undo={settled ? () => bring.undo(row.key) : null}
                    undoText={w.undo.one}
                    next={row.tone === 'good' ? pictures(group.directory) : null}
                    open={(way) => open(way, group.directory)}
                  />
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {settled && (rows.length > 0 || problem) ? (
        <div className={s.actions}>
          {again ? (
            <Button primary onClick={bring.again}>
              {w.again}
            </Button>
          ) : rows.length > 0 ? (
            <Button primary onClick={bring.close}>
              {w.close}
            </Button>
          ) : null}
          {bring.canUndoAll ? (
            <Button icon={Undo2} onClick={bring.undoAll}>
              {w.undo.all}
            </Button>
          ) : null}
          {again && rows.length > 0 ? <Button onClick={bring.close}>{w.close}</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Cameras come in without anyone who may see them: that choice is next, and only the owner makes it. */
function usePictures() {
  const here = useHomeBoxHere();
  const o = useHouseholdOptions();
  const navigate = useNavigate();
  return (family: string) => {
    const one = connectorStory(family, o.locale)?.after.find((a) => a.door === 'pictures');
    const to = one && here && afterPlace('pictures', here);
    return to ? { text: one.title, open: () => void navigate(to as never) } : null;
  };
}

/** How many connections these rows are of. */
const holds = (groups: BringRunHook['groups'], rows: BringRowView[]) =>
  groups.filter((group) => group.all.some(({ item }) => rows.some((r) => r.key === item.key))).length;

/**
 * ESPHome's devices are one connection. What is the same for all of them, such as a passkey to add first, is said once
 * under its name; what came is a line each, as each can be taken back.
 */
const same = (rows: (BringRowView | undefined)[]) =>
  rows.length > 1 && rows.every((r) => r && r.is === rows[0]?.is && r.line === rows[0]?.line && !r.undo);
function alike(rows: (BringRowView | undefined)[], title: string): BringRowView[] {
  const all = rows.filter((r) => r !== undefined);
  if (all.length < 2) return all;
  if (same(all)) return [{ ...(all[0] as BringRowView), name: title }];
  return all.map((r) => (r.tone === 'good' ? { ...r, line: null } : r));
}

/** Asking the Whombat, then the passkey's prompt, or the button that opens it again. */
export function BringTouch({
  bring: { w, phase, prompt, touch, cancel },
}: {
  bring: Pick<BringRunHook, 'w' | 'phase' | 'prompt' | 'touch' | 'cancel'>;
}) {
  if (phase === 'asking') return <Busy>{w.touch.asking}</Busy>;
  if (phase !== 'touch') return null;
  return (
    <>
      <Note icon={KeyRound} role="status" data="bring-touch">
        {prompt ? w.touch.open : w.touch.again}
      </Note>
      {prompt ? null : (
        <div className={s.actions}>
          <Button primary icon={KeyRound} onClick={touch}>
            {w.touch.button}
          </Button>
          <Button onClick={cancel}>{w.notice.notNow}</Button>
        </div>
      )}
    </>
  );
}

function Row({
  row,
  small,
  undo,
  undoText,
  next,
  open,
}: {
  row: BringRowView;
  small: boolean;
  undo: (() => void) | null;
  undoText: string;
  next: { text: string; open: () => void } | null;
  open: (way: BringWay) => void;
}) {
  const { way } = row;
  return (
    <div className={cx(b.row, row.line && b.says)} data-connect-brought-row={row.tone}>
      <div className={s.words}>
        {small ? <span>{row.name}</span> : <h3 className={s.h3}>{row.name}</h3>}
        <span className={b.is} data-tone={row.tone} role="status">
          {row.tone === 'busy' ? (
            <Icon icon={LoaderCircle} size={14} className={s.spin} />
          ) : row.tone === 'good' ? (
            <Icon icon={Check} size={14} />
          ) : row.tone === 'plain' ? null : (
            <Icon icon={CircleAlert} size={14} />
          )}
          {row.is}
        </span>
        {row.line ? <small>{row.line}</small> : null}
        {row.undo?.problem ? <small className={s.warn}>{row.undo.problem}</small> : null}
        {next ? (
          <LinkButton icon={Users} onClick={next.open}>
            {next.text}
          </LinkButton>
        ) : null}
      </div>
      {way || (row.undo?.can && undo) ? (
        <div className={cx(s.actions, b.end)}>
          {way ? (
            <Button label={`${way.text} · ${row.name}`} onClick={() => open(way)}>
              {way.text}
            </Button>
          ) : null}
          {row.undo?.can && undo ? (
            <Button icon={Undo2} label={`${undoText} · ${row.name}`} onClick={undo}>
              {undoText}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
