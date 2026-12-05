/**
 * Settings → Software development → Council: who sits when the person doesn't name a council (Default, T3 Code's own,
 * whose seats show as the explanation; or two to four picked), its most rounds and its stop score.
 */
import { councilSeatView } from '@whombat/client';
import {
  COUNCIL_MEMBERS_MAX,
  type CouncilProviderOption,
  type CouncilSeatSetup,
  type SoftwareCouncil,
} from '@whombat/core';
import { Plus } from 'lucide-react';
import { useId } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useWebI18n } from '../../i18n/provider';
import settings from '../settings/SettingsScreen.module.css';
import { Field } from './KindsSection';
import { ModelPicker } from './ModelPicker';
import s from './Software.module.css';
import { COUNCIL_ROUNDS, isMissing, modelKey, nextModel, STOP_SCORES } from './softwareModel';

interface CouncilProps {
  council: SoftwareCouncil;
  options: readonly CouncilProviderOption[] | null;
  missing: ReadonlySet<string>;
  /** The seats T3 Code's own council sits now: what Default means. */
  sits: readonly CouncilSeatSetup[];
  onChange: (update: (c: SoftwareCouncil) => SoftwareCouncil) => void;
}

export function CouncilSection({ council, options, missing, sits, onChange }: CouncilProps) {
  const { t, tag, locale } = useWebI18n();
  const ids = useId();
  const picked = council.seats.length > 0;
  const keys = council.seats.map(modelKey);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });

  const pick = (mode: 'default' | 'pick') =>
    onChange((c) => {
      if (mode === 'default') return { ...c, seats: [] };
      if (c.seats.length >= 2 || !options) return c;
      const first = nextModel(options, []);
      const second = first ? nextModel(options, [first]) : null;
      return first && second ? { ...c, seats: [first, second] } : c;
    });
  // Picking needs two models T3 Code runs now.
  const canPick = options !== null && options.reduce((n, p) => n + p.models.length, 0) >= 2;

  return (
    <section className={settings.section} aria-labelledby={`${ids}-title`} data-software-council="">
      <SectionLabel as="h2" id={`${ids}-title`}>
        {t('sw.council.title')}
      </SectionLabel>
      <p className={settings.sectionHint}>{t('sw.council.hint')}</p>
      <div className={cx(settings.card, s.card, s.pad)}>
        <Field label={t('sw.council.members')}>
          {canPick || picked ? (
            <SegmentedControl<'default' | 'pick'>
              label={t('sw.council.members')}
              role="radiogroup"
              size="sm"
              disabled={!canPick}
              options={[
                { value: 'default', label: t('sw.default') },
                { value: 'pick', label: t('sw.council.pick') },
              ]}
              value={picked ? 'pick' : 'default'}
              onChange={pick}
            />
          ) : null}
          {picked ? (
            <>
              {council.seats.map((seat, i) => (
                <ModelPicker
                  key={modelKey(seat)}
                  label={t('sw.council.member', { n: i + 1 })}
                  value={seat}
                  options={options}
                  taken={keys}
                  missing={isMissing(missing, seat)}
                  onChange={(next) =>
                    next && onChange((c) => ({ ...c, seats: c.seats.map((x, j) => (j === i ? next : x)) }))
                  }
                  {...(options !== null &&
                    council.seats.length > 2 && {
                      onRemove: () => onChange((c) => ({ ...c, seats: c.seats.filter((_, j) => j !== i) })),
                      removeLabel: t('sw.council.removeMember', { n: i + 1 }),
                    })}
                />
              ))}
              <span className={s.fieldHint}>{t('sw.council.size')}</span>
              {options !== null && council.seats.length < COUNCIL_MEMBERS_MAX ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className={s.add}
                  iconStart={<Icon icon={Plus} size={14} />}
                  onClick={() =>
                    onChange((c) => {
                      const next = nextModel(options, c.seats);
                      return next ? { ...c, seats: [...c.seats, next] } : c;
                    })
                  }
                >
                  {t('sw.council.addMember')}
                </Button>
              ) : null}
            </>
          ) : (
            <DefaultSeats sits={sits} options={options} tag={tag} />
          )}
        </Field>
        <div className={s.selectField}>
          <span className={s.fieldMain}>
            <label className={s.fieldLabel} htmlFor={`${ids}-rounds`}>
              {t('sw.council.rounds')}
            </label>
            <span className={s.fieldHint}>{t('sw.council.roundsHint')}</span>
          </span>
          <select
            id={`${ids}-rounds`}
            className={cx(s.select, s.small)}
            value={council.rounds ?? ''}
            onChange={(e) => {
              const rounds = e.target.value ? Number(e.target.value) : null;
              onChange((c) => ({ ...c, rounds }));
            }}
          >
            <option value="">{t('sw.default')}</option>
            {COUNCIL_ROUNDS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div className={s.selectField}>
          <span className={s.fieldMain}>
            <label className={s.fieldLabel} htmlFor={`${ids}-target`}>
              {t('sw.council.target')}
            </label>
            <span className={s.fieldHint}>{t('sw.council.targetHint')}</span>
          </span>
          <select
            id={`${ids}-target`}
            className={cx(s.select, s.small)}
            value={council.target ?? ''}
            onChange={(e) => {
              const target = e.target.value ? Number(e.target.value) : null;
              onChange((c) => ({ ...c, target }));
            }}
          >
            <option value="">{t('sw.default')}</option>
            {STOP_SCORES.map((n) => (
              <option key={n} value={n}>
                {number.format(n)}
              </option>
            ))}
          </select>
        </div>
      </div>
    </section>
  );
}

/** T3 Code's own council, a line per seat, as what Default means now. */
function DefaultSeats({
  sits,
  options,
  tag,
}: {
  sits: readonly CouncilSeatSetup[];
  options: readonly CouncilProviderOption[] | null;
  tag: string | undefined;
}) {
  const { t } = useWebI18n();
  if (sits.length === 0) return <span className={s.quiet}>{t('sw.council.sitsUnknown')}</span>;
  return (
    <>
      <span className={s.quiet}>{t('sw.council.sits')}</span>
      <ul className={s.seats} data-council-default="">
        {sits.map((seat) => {
          const view = councilSeatView(seat, options, tag);
          return (
            <li key={modelKey(seat)} className={cx(s.seat, !view.available && s.muted)}>
              <span className={s.provider}>{view.provider}</span>
              <span>{view.line}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
