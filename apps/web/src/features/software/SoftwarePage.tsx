/**
 * Settings → **Software development** (Whombat docs/decisions/software.md), the owner's: the switch and, under it, the
 * projects switch, which save at once; then which AI builds each kind of coding work at which effort, who reviews it,
 * who steps in, the council when none is named and the rules every coding job keeps, edited together and kept with the
 * Save bar (“Unsaved changes · Discard · Save”) as the assistant's other multi-field pages are. While T3 Code isn't
 * connected the page says so and offers to connect it; while it can't be reached the saved choices read in words.
 */
import { createLink } from '@tanstack/react-router';
import { ApiError, InvalidRequestError, problemText } from '@whombat/client';
import { useMyRole, useSaveSoftware, useSetSoftwareOn, useSoftware } from '@whombat/client/react';
import type { SoftwareSetup } from '@whombat/core';
import type { SoftwareResponse } from '@whombat/core/contracts';
import { useId, useMemo, useState } from 'react';
import { LoadErrorNote } from '../../app/runtime';
import { ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import { SaveBar } from '../agent/settings/SaveBar';
import { useDraft } from '../agent/settings/useDraft';
import { outcomeText, refusalText } from '../conversations/refusal';
import settings from '../settings/SettingsScreen.module.css';
import { CouncilSection } from './CouncilSection';
import { KindsSection } from './KindsSection';
import { ProjectsSwitch } from './ProjectsSwitch';
import { RulesSection } from './RulesSection';
import s from './Software.module.css';
import { missingModels, setupBody, setupProblem, withFinishLineAdded, withKind } from './softwareModel';

const RouterButtonLink = createLink(ButtonLink);

/** The setup without when it last changed: what the page edits. */
function editable(saved: SoftwareResponse['setup']): SoftwareSetup {
  const { updatedAt: _at, ...setup } = saved;
  return setup;
}

/** The server's sentence when it refuses the setup (`validation_failed`), else null. */
function refusalOf(err: unknown): string | null {
  if (err instanceof InvalidRequestError) return Object.values(err.fields).flat()[0] ?? err.message;
  if (err instanceof ApiError && err.code === 'validation_failed')
    return Object.values(err.fields).flat()[0] ?? err.message;
  return null;
}

export function SoftwarePage({ burrow }: { burrow: string }) {
  const { t } = useWebI18n();
  const role = useMyRole(burrow);
  const { data, error, refetch } = useSoftware({ params: { burrow } }, { retry: false });
  if (role.known && role.role !== 'owner') return null;
  if (!data)
    return error ? (
      <LoadErrorNote
        error={error}
        // An older Whombat doesn't have this page yet; else try again.
        message={
          error instanceof ApiError && (error.status === 404 || error.status === 501)
            ? refusalText(error, t('sw.loadFailed'))
            : t('sw.loadFailed')
        }
        onRetry={() => void refetch()}
      />
    ) : (
      <SkeletonRows count={3} lines={2} />
    );
  return <SoftwareEditor burrow={burrow} data={data} />;
}

function SoftwareEditor({ burrow, data }: { burrow: string; data: SoftwareResponse }) {
  const { t, tag } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const setOn = useSetSoftwareOn(burrow);
  const saveSoftware = useSaveSoftware();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const seed = useMemo(() => editable(data.setup), [data.setup]);
  const form = useDraft<SoftwareSetup>(seed);
  const missing = useMemo(() => missingModels(seed, data.missing), [seed, data.missing]);
  const on = wanted ?? data.on;
  // Turning it on needs T3 Code; turning it off never does.
  const switchable = data.on || data.t3 !== 'not_connected';

  const toggle = async (next: boolean) => {
    if (setOn.isPending || next === data.on) return;
    setWanted(next);
    try {
      const result = await setOn.mutateAsync({ params: { burrow }, body: { on: next } });
      if (result.status !== 'ok') toast.show(outcomeText(result));
    } catch (err) {
      toast.show(
        err instanceof ApiError
          ? refusalText(err, problemText(err, undefined, tag))
          : problemText(err, undefined, tag),
      );
    } finally {
      setWanted(null);
    }
  };

  const save = async () => {
    const draft = form.draft;
    if (!draft) return;
    const problem = setupProblem(draft);
    if (problem) {
      setNotice(t(`sw.rules.${problem}`));
      return;
    }
    setNotice(null);
    try {
      const result = await saveSoftware.mutateAsync({
        params: { burrow },
        body: { setup: setupBody(draft) },
      });
      if (result.status !== 'ok') {
        setNotice(outcomeText(result));
        return;
      }
      const kept = editable(result.data.setup);
      form.saved(() => kept);
      form.edit(() => kept);
      toast.show(t('sw.saved'));
    } catch (err) {
      const refused = refusalOf(err);
      if (refused) setNotice(refused);
      else throw err;
    }
  };

  const draft = form.draft ?? seed;
  return (
    <div className={settings.panel} data-software={on ? 'on' : 'off'} data-software-t3={data.t3}>
      <p className={s.intro}>{t('sw.intro')}</p>
      <section className={settings.section} aria-label={t('sw.switch')}>
        <div className={cx(settings.card, s.card)}>
          <div className={settings.row}>
            <span className={settings.rowMain}>
              <label className={settings.rowTitle} htmlFor={`${ids}-on`}>
                {t('sw.switch')}
              </label>
              <span className={settings.rowMeta} id={`${ids}-hint`}>
                {t('sw.switchLine')}
              </span>
            </span>
            <Toggle
              id={`${ids}-on`}
              checked={on}
              disabled={setOn.isPending || !switchable}
              aria-describedby={`${ids}-hint`}
              onCheckedChange={(next) => void toggle(next)}
            />
          </div>
          {data.on ? (
            <ProjectsSwitch
              burrow={burrow}
              software={data.on}
              projects={data.projects}
              projectsAllowed={data.projectsAllowed}
            />
          ) : null}
        </div>
        {data.t3 === 'not_connected' ? (
          <div className={s.notice} data-software-needs-t3="">
            <span>{t('sw.needsT3')}</span>
            <RouterButtonLink
              variant="secondary"
              size="sm"
              to="/settings"
              search={{ tab: 'connections', connection: 't3code' } as never}
            >
              {t('sw.connectT3')}
            </RouterButtonLink>
          </div>
        ) : data.t3 === 'unreachable' ? (
          <p className={s.notice}>{t('sw.unreachable')}</p>
        ) : null}
      </section>
      {data.on ? (
        <>
          <KindsSection
            setup={draft}
            options={data.options}
            missing={missing}
            onKind={(kind, update) => form.edit((d) => withKind(d, kind, update))}
          />
          <CouncilSection
            council={draft.council}
            options={data.options}
            missing={missing}
            sits={data.council}
            onChange={(update) => form.edit((d) => ({ ...d, council: update(d.council) }))}
          />
          <RulesSection
            rules={draft.rules}
            repos={data.repos}
            onChange={(update) => form.edit((d) => ({ ...d, rules: update(d.rules) }))}
            onAddRepo={() => form.edit((d) => withFinishLineAdded(d, data.repos))}
          />
        </>
      ) : null}
      <SaveBar
        dirty={form.dirty}
        saving={saveSoftware.isPending}
        notice={notice}
        onSave={save}
        onDiscard={() => {
          setNotice(null);
          form.discard();
        }}
      />
    </div>
  );
}
