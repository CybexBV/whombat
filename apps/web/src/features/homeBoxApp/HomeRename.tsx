/**
 * A home's name on its own pages (docs/decisions/multi-box.md): owners and admins rename it from its Settings, through
 * the home's own `place.set`; and whoever opens it keeps this browser's list in step with the name the home has, so the
 * name menu, All Whombats and Manage show a new name at once, also one given on another device.
 */
import { homeBoxErrorText } from '@whombat/client/home-box';
import { homeDiscoverySpoken, homePowers } from '@whombat/client/home-box-app';
import { useHomePlace, useHomePlaceSet } from '@whombat/client/home-box-app/react';
import { accountPageWords } from '@whombat/client/managed';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import ds from '../homeBox/HomeDiscovery.module.css';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { readWebOwnHomeBoxes } from './stores';

/** The longest name a home takes. */
const NAME_MAX = 80;

/** This browser's own list says `name` for the home from now on (the name menu reads it). */
function keepName(here: HomeBoxHere, name: string): void {
  const own = readWebOwnHomeBoxes().find((b) => b.box === here.box);
  if (own && own.name !== name) here.hub.remember({ ...own, name });
}

/** Inside a home's pages: the name the home has, kept in this browser's list once it is read. */
export function HomeNameKept() {
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const place = useHomePlace(here?.app ?? null, open);
  const name = place.data?.name ?? null;
  useEffect(() => {
    if (here && name) keepName(here, name);
  }, [here, name]);
  return null;
}

/** Whether the person may rename this home now: an owner or admin, over an open session that speaks `place.set`. */
export function canRenameHome(here: HomeBoxHere): boolean {
  if (here.state.phase !== 'open' || !homeDiscoverySpoken(here.state.api) || !here.role) return false;
  return homePowers(here.role).setUp;
}

/** “Rename” beside the home's name in its Settings, and the small form it opens. */
export function HomeRenameButton({ here, name }: { here: HomeBoxHere; name: string }) {
  const { tag } = useWebI18n();
  const w = useMemo(() => accountPageWords(tag).rename, [tag]);
  const toast = useToast();
  const save = useHomePlaceSet(here.app);
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = draft.trim();
    if (!next) return setProblem(w.empty);
    if (next === name) return setOpen(false);
    setProblem(null);
    save.mutate(
      { name: next },
      {
        onSuccess: (place) => {
          keepName(here, place.name);
          toast.show(w.saved(place.name));
          setOpen(false);
        },
        onError: (error) => setProblem(homeBoxErrorText(error, { locale: tag }) || w.failed),
      },
    );
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        aria-label={w.buttonLabel(name)}
        data-home-rename=""
        onClick={() => {
          setDraft(name);
          setProblem(null);
          setOpen(true);
        }}
      >
        {w.button}
      </Button>
      <Modal open={open} onOpenChange={(v) => !v && setOpen(false)}>
        <ModalTitle>{w.title}</ModalTitle>
        <p className={ds.muted}>{w.lead}</p>
        <form onSubmit={submit} className={ds.stack} data-home-rename-form="">
          <label className={ds.field} htmlFor={fieldId}>
            {w.label}
            <input
              id={fieldId}
              type="text"
              className={ds.input}
              value={draft}
              maxLength={NAME_MAX}
              onChange={(e) => setDraft(e.target.value)}
              // biome-ignore lint/a11y/noAutofocus: the form opens only to type the name
              autoFocus
              required
            />
          </label>
          {problem ? (
            <p className={ds.feedbackWarn} role="alert">
              {problem}
            </p>
          ) : null}
          <div className={ds.rowActions}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)}>
              {w.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={save.isPending}>
              {save.isPending ? w.saving : w.save}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
