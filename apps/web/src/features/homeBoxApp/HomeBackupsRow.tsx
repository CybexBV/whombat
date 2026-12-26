/** The owner's own Home backups, in the same sealed session as Settings. */
import { type HomeBoxSettings, homeBoxWords } from '@whombat/client/home-box';
import { HOME_KIT_MAX_BYTES, homeAdviceAvailable, homeBoxName } from '@whombat/client/home-box-app';
import {
  useHomeBackupRecovery,
  useHomeBackupVerification,
  useHomePlace,
  useHomeRehearsal,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, History, RefreshCw, ShieldCheck } from 'lucide-react';
import { useId, useRef } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { saveBlob } from '../../lib/saveBlob';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import hb from '../homeBox/HomeBox.module.css';
import type { HomeBoxHere } from './context';
import s from './HomeBackupsRow.module.css';
import home from './HomePeoplePage.module.css';
import { pageHomePasskeyRpId } from './passkey';

export function HomeBackupsRow({
  here,
  settings,
  last,
}: {
  here: HomeBoxHere;
  settings: HomeBoxSettings;
  last: string;
}) {
  const { tag } = useWebI18n();
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const flow = useHomeBackupRecovery({
    app: here.app,
    home: { box: here.box, name: homeBoxName(here.entry) },
    platform: webAuthnExists() ? PASSKEYS : null,
    rpId: pageHomePasskeyRpId(),
    browser: true,
    locale: tag,
    async save(name, text) {
      saveBlob(new Blob([text], { type: 'application/octet-stream' }), name);
      return true;
    },
  });
  const { w, b, recovery, busy, problem, dialog } = flow;
  const onScreen = settings.backups.recovery === 'on_screen';
  return (
    <div className={hb.row} data-home-box-row="backups">
      <dt className={hb.rowLabel}>{homeBoxWords(tag).box.backups}</dt>
      <dd className={hb.rowText}>
        {flow.create ? w.lead : w.noKits}
        <small className={hb.rowSmall}>{last}</small>
        <SavedChecks here={here} locale={tag} />
        {onScreen ? (
          <div className={hb.recovery} data-home-box-recovery="on_screen">
            <span>{w.onScreen}</span>
            <Button size="sm" disabled={busy} onClick={flow.written}>
              {recovery.wroteIt}
            </Button>
          </div>
        ) : null}
        <div className={cx(hb.rowButtons, s.actions)}>
          {flow.create ? (
            <Button size="sm" disabled={busy} onClick={flow.create}>
              {w.save}
            </Button>
          ) : null}
          <Button size="sm" disabled={busy} onClick={flow.restore} data-home-box-restore="">
            {b.restore}
          </Button>
        </div>
        <span className={hb.rowSmall} role="status">
          {!dialog && busy ? w.working : flow.notice}
        </span>
        {!dialog && problem ? (
          <p className={hb.problem} role="alert">
            {problem}
          </p>
        ) : null}
        {dialog ? (
          <Modal open onOpenChange={(open) => !open && flow.close()} padded={false} className={home.dialog}>
            <ModalTitle className={home.dialogTitle}>{dialog.title}</ModalTitle>
            <div className={s.body} aria-live="polite">
              {dialog.lines.map((line) => (
                <p key={line} className={home.dialogLine}>
                  {line}
                </p>
              ))}
              {dialog.choices?.map((row) => (
                <Button
                  key={row.name}
                  className={s.choice}
                  block
                  onClick={row.run}
                  disabled={busy || row.disabled}
                >
                  {row.label}
                </Button>
              ))}
              {dialog.openKit ? (
                <>
                  <Button onClick={() => file.current?.click()} disabled={busy}>
                    {w.pick}
                  </Button>
                  <input
                    ref={file}
                    hidden
                    type="file"
                    accept=".json,application/json,application/octet-stream"
                    aria-label={w.pick}
                    onChange={(event) => {
                      const picked = event.target.files?.[0];
                      event.target.value = '';
                      if (picked)
                        dialog.openKit?.(async () =>
                          picked.size <= HOME_KIT_MAX_BYTES ? picked.text() : '',
                        );
                    }}
                  />
                </>
              ) : null}
              {dialog.code ? (
                <div className={cx(home.field, hb.codeField)}>
                  <label htmlFor={id} className={home.fieldLabel}>
                    {b.recoveryCode}
                  </label>
                  <input
                    id={id}
                    className={cx(hb.input, s.code)}
                    type="password"
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-describedby={`${id}-hint`}
                    value={dialog.code.value}
                    disabled={busy}
                    onChange={(event) => dialog.code?.change(event.target.value)}
                  />
                  <span className={s.hint} id={`${id}-hint`}>
                    {b.recoveryHint}
                  </span>
                </div>
              ) : null}
              {dialog.manual ? (
                <Button disabled={busy} onClick={dialog.manual.run}>
                  {dialog.manual.label}
                </Button>
              ) : null}
              {dialog.acknowledge ? (
                <label className={hb.pickRow}>
                  <input
                    type="checkbox"
                    checked={dialog.acknowledge.checked}
                    onChange={(event) => dialog.acknowledge?.change(event.target.checked)}
                    disabled={busy}
                  />
                  {dialog.acknowledge.label}
                </label>
              ) : null}
            </div>
            {problem ? (
              <p className={hb.problem} role="alert">
                {problem}
              </p>
            ) : null}
            <div className={cx(home.dialogActions, s.actions)}>
              <Button size="lg" className={home.dialogButton} disabled={busy} onClick={flow.close}>
                {b.cancel}
              </Button>
              {dialog.submit ? (
                <Button
                  key={dialog.submit.label}
                  className={home.dialogButton}
                  size="lg"
                  variant="primary"
                  disabled={busy || dialog.submit.disabled}
                  onClick={dialog.submit.run}
                >
                  {busy ? w.working : dialog.submit.label}
                </Button>
              ) : null}
            </div>
          </Modal>
        ) : null}
      </dd>
    </div>
  );
}

function SavedChecks({ here, locale }: { here: HomeBoxHere; locale?: string }) {
  const timeZone = useHomePlace(here.app, homeAdviceAvailable(here.state)).data?.timeZone;
  const test = useHomeBackupVerification(here, { locale, timeZone });
  const rehearsal = useHomeRehearsal(here, { locale, timeZone });
  return (
    <>
      <CheckResult test={test} />
      <CheckResult test={rehearsal} update />
    </>
  );
}

function CheckResult({
  test,
  update,
}: {
  test: ReturnType<typeof useHomeBackupVerification> | ReturnType<typeof useHomeRehearsal>;
  update?: boolean;
}) {
  if (!test) return null;
  const { view, warn } = test;
  const passed = view?.state === 'verified';
  return (
    <section
      className={s.test}
      aria-label={test.title}
      data-home-restore-test={update ? undefined : ''}
      data-home-update-test={update ? '' : undefined}
    >
      <div className={s.testHead}>
        <h3>{test.title}</h3>
        <Button
          size="sm"
          variant="ghost"
          className={s.refresh}
          disabled={test.reading}
          onClick={test.refresh}
          iconStart={<Icon icon={RefreshCw} size={15} />}
        >
          {test.refreshLabel}
        </Button>
      </div>
      <div role="status">
        <strong className={cx(s.result, warn && hb.warn, passed && hb.ok)}>
          <Icon icon={warn ? CircleAlert : passed ? ShieldCheck : History} size={17} />
          {test.label}
        </strong>
        {view ? (
          <>
            <span className={hb.rowSmall}>{view.detail}</span>
            {view.times.length ? (
              <dl className={s.times}>
                {view.times.map(({ label, when }) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{when}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {view.noSuccess ? <span className={hb.rowSmall}>{view.noSuccess}</span> : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
