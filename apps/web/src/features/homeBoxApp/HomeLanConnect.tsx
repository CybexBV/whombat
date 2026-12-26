import type { HomeConnection } from '@whombat/client/home-box-app';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import home from '../homeBox/HomeBox.module.css';
import s from '../homeBox/HomeDiscovery.module.css';
import type { HomeBoxHere } from './context';
import { privateHomeAddress } from './homeLanAddress';

type Problem = 'invalid' | 'denied' | 'unsupported' | 'failed';

async function denied() {
  // Browsers differ on the permission name and whether it is queryable. The socket asks for permission.
  for (const name of ['local-network', 'local-network-access']) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state === 'denied';
    } catch {
      // The WebSocket may still be supported.
    }
  }
  return false;
}

export function HomeLanForm({
  here,
  onClose,
  onSpeech,
}: {
  here: HomeBoxHere;
  onClose: () => void;
  onSpeech?: (connection: HomeConnection) => void;
}) {
  const { t } = useWebI18n();
  const id = useId();
  const [address, setAddress] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    const ip = privateHomeAddress(address);
    if (!ip) return setProblem('invalid');
    if (!here.hub.connectLocal || !window.isSecureContext || !window.Worker || !window.WebSocket)
      return setProblem('unsupported');
    const request = new AbortController();
    pending.current = request;
    setProblem(null);
    setBusy(true);
    try {
      if (await denied()) return setProblem('denied');
      if (request.signal.aborted) return;
      const connection = await here.hub.connectLocal(
        here.box,
        ip,
        onSpeech ? 'speech' : 'home',
        request.signal,
      );
      if (request.signal.aborted) {
        if (onSpeech) connection?.close();
      } else if (!connection) {
        setProblem((await denied()) ? 'denied' : 'failed');
      } else if (onSpeech) {
        onSpeech(connection);
      } else {
        onClose();
      }
    } catch {
      if (!request.signal.aborted) setProblem('failed');
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  };

  return (
    <form className={s.stack} onSubmit={submit}>
      <p className={home.dialogText} id={`${id}-hint`}>
        {t('homeLan.hint')}
      </p>
      <label className={s.field} htmlFor={id}>
        {t('homeLan.address')}
        <Input
          id={id}
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          aria-describedby={`${id}-hint`}
          invalid={problem === 'invalid'}
          disabled={busy}
          value={address}
          onChange={(e) => {
            setAddress(e.currentTarget.value);
            setProblem(null);
          }}
        />
      </label>
      {problem ? (
        <p className={s.feedbackWarn} role="alert">
          {t(`homeLan.${problem}`)}
        </p>
      ) : null}
      <div className={s.rowActions}>
        <Button type="submit" variant="primary" disabled={busy || !address.trim()}>
          {t(busy ? 'homeLan.connecting' : 'homeLan.connect')}
        </Button>
        <Button
          onClick={() => {
            pending.current?.abort();
            onClose();
          }}
        >
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** The browser setting is also available when the paired home has no working Link. */
export function HomeLanButton({ here }: { here: HomeBoxHere }) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState(false);
  if (!here.hub.connectLocal) return null;
  if (here.state.phase === 'open' && here.state.reach?.route === 'home_network') {
    return (
      <div className={s.actionsBar}>
        <span role="status">{t('homeLan.connected')}</span>
        {here.entry.reach.length > 0 ? (
          <Button onClick={() => here.connection.retry()}>{t('homeLan.automatic')}</Button>
        ) : null}
      </div>
    );
  }
  return (
    <>
      <Button size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t('homeLan.title')}
      </Button>
      <Modal open={open} onOpenChange={setOpen} padded={false} className={home.dialog}>
        <ModalTitle className={home.dialogTitle}>{t('homeLan.title')}</ModalTitle>
        <HomeLanForm here={here} onClose={() => setOpen(false)} />
      </Modal>
    </>
  );
}
