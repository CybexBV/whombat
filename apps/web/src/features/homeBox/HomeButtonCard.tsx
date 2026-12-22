/**
 * What a button does, on its device's page (Home API 2.54): each button of the device with the automations it starts, a
 * new automation that starts on it, and its name; a scene key also names its scene numbers. Only for owners and admins
 * of a Home box that speaks it; every other device's page stays as it was.
 */

import { Link, useNavigate } from '@tanstack/react-router';
import {
  type HomeButtonRow,
  homeButtonKey,
  homeButtonStart,
  homePressText,
  homeRuleEditorWords,
  homeSince,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import {
  useHomeButtonName,
  useHomeButtonStartGive,
  useHomeDeviceButtons,
} from '@whombat/client/home-box-app/react';
import { CircleDot, Pencil, Plus } from 'lucide-react';
import { type FormEvent, useContext, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useLocaleWords } from '../../i18n/localeWords';
import { useHomeBoxHere } from '../homeBoxApp/context';
import e from './HomeRuleEditor.module.css';
import b from './HomeRuleEditorButtons.module.css';
import styles from './HomeSection.module.css';
import { homeRuleEditPath, homeRulePath } from './homeParts';
import { type HomeRulesHere, RulesContext, useHomeRulesHere } from './homeRulesContext';

type Naming = { row: HomeButtonRow; scene: number | null; name: string };

export function HomeButtonCard({ device }: { device: string }) {
  // Read without asking for the automations: only a device with buttons names them.
  const r = useContext(RulesContext);
  const rows = useHomeDeviceButtons(r?.app ?? null, r?.minor, !!r?.may, device);
  return r?.may && rows?.length ? <ButtonCard device={device} rows={rows} /> : null;
}

function ButtonCard({ device, rows }: { device: string; rows: readonly HomeButtonRow[] }) {
  const r = useHomeRulesHere() as HomeRulesHere;
  const here = useHomeBoxHere();
  const w = useLocaleWords(homeRuleEditorWords);
  const navigate = useNavigate();
  const give = useHomeButtonStartGive(here?.box);
  const [naming, setNaming] = useState<Naming | null>(null);
  const ruleName = (rule: string) => r.rules.data?.rules.find((x) => x.rule === rule)?.name ?? null;
  return (
    <section className={styles.card} data-home-button-card={device}>
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={CircleDot} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{w.page.title}</h3>
          <small>{w.page.sub}</small>
        </div>
      </div>
      {rows.map((row) => (
        <div key={homeButtonKey(row.button)} className={b.button} data-home-button={row.button.value}>
          <div className={styles.tx}>
            <b>{row.name}</b>
            <small>
              {row.last
                ? fillWords(w.page.last, {
                    when: homeSince(row.last.at, r.o),
                    how: homePressText(row.last.press, w, row),
                  })
                : w.page.never}
            </small>
          </div>
          <ul>
            {row.rules.length ? (
              row.rules.map((rule) => (
                <li key={rule}>
                  <Link to={homeRulePath(r.base, rule) as never}>{ruleName(rule) ?? '…'}</Link>
                </li>
              ))
            ) : (
              <li className={styles.muted}>{w.page.none}</li>
            )}
            {row.scenes?.map((s) => (
              <li key={s.number}>
                <span>{homePressText({ is: 'scene', number: s.number }, w, row)}</span>
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.ghost)}
                  aria-label={fillWords(w.page.renameScene, { number: String(s.number) })}
                  onClick={() => setNaming({ row, scene: s.number, name: s.name ?? '' })}
                >
                  {w.page.rename}
                </button>
              </li>
            ))}
          </ul>
          <div className={b.tools}>
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              aria-label={fillWords(w.page.makeFor, { name: row.name })}
              onClick={() => {
                give(homeButtonStart(row));
                void navigate({ to: homeRuleEditPath(r.base, null) } as never);
              }}
              data-home-button-make=""
            >
              <Icon icon={Plus} size={16} />
              {w.page.make}
            </button>
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              aria-label={fillWords(w.page.renameFor, { name: row.name })}
              onClick={() => setNaming({ row, scene: null, name: '' })}
              data-home-button-rename=""
            >
              <Icon icon={Pencil} size={16} />
              {w.page.rename}
            </button>
          </div>
        </div>
      ))}
      <Modal open={naming !== null} onOpenChange={(o) => !o && setNaming(null)}>
        {naming ? <NameForm naming={naming} onClose={() => setNaming(null)} /> : null}
      </Modal>
    </section>
  );
}

function NameForm({ naming, onClose }: { naming: Naming; onClose: () => void }) {
  const r = useHomeRulesHere();
  const w = useLocaleWords(homeRuleEditorWords);
  const id = useId();
  const save = useHomeButtonName(r?.app ?? null);
  const [name, setName] = useState(naming.name);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate(
      {
        button: naming.row.button,
        ...(naming.scene === null ? {} : { scene: naming.scene }),
        name: name.trim() || null,
      },
      { onSuccess: onClose },
    );
  };
  return (
    <form className={b.dialog} onSubmit={submit}>
      <ModalTitle className={b.title}>
        {naming.scene === null
          ? fillWords(w.page.renameFor, { name: naming.row.name })
          : fillWords(w.page.renameScene, { number: String(naming.scene) })}
      </ModalTitle>
      <label className={b.field} htmlFor={id}>
        {w.page.name}
        <input
          id={id}
          className={e.input}
          value={name}
          maxLength={80}
          onChange={(ev) => setName(ev.target.value)}
          data-home-button-name=""
        />
        {naming.scene === null ? <span>{w.page.nameHint}</span> : null}
      </label>
      {save.isError ? (
        <p className={e.problem} role="alert">
          {w.page.saveFailed}
        </p>
      ) : null}
      <div className={b.actions}>
        <button type="submit" className={styles.btn} disabled={save.isPending}>
          {w.page.save}
        </button>
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onClose}>
          {w.page.cancel}
        </button>
      </div>
    </form>
  );
}
