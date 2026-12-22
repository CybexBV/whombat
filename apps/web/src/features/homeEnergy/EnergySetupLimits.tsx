/** The home's own limits. None has a default: until someone fills one in, Home adds nothing. */
import { energyLimitsOpen, homeEnergySetupWords } from '@whombat/client/home-box-app';
import type { useEnergyLimitsForm } from '@whombat/client/home-box-app/react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import h from '../homeBox/HomeSection.module.css';
import { EnergyAnswers } from './EnergySetupEquipment';
import { EnergyFieldRow, type EnergyPartProps, EnergySaid, PartHead } from './energySetupParts';
import s from './HomeEnergySetup.module.css';

export function LimitsPart({
  setup,
  view,
  state,
  o,
  form,
}: EnergyPartProps & { form: ReturnType<typeof useEnergyLimitsForm> }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  return (
    <section className={s.part}>
      <PartHead part="limits" title={w.steps.limits} lead={w.limits.lead} />
      <div className={cx(h.card, s.pad)}>
        {view.owner ? (
          <form
            className={s.form}
            onSubmit={(e) => {
              e.preventDefault();
              form.save();
            }}
          >
            {form.fields.map((field) => (
              <EnergyFieldRow
                key={field.key}
                at="limits"
                field={field}
                form={form.form}
                onChange={form.set}
                wrong={form.wrong?.field === field.key ? form.wrong.text : null}
                locale={o.locale}
              />
            ))}
            {energyLimitsOpen(setup.limits) ? <EnergySaid>{w.limits.ask}</EnergySaid> : null}
            {form.error ? <EnergySaid wrong>{form.error}</EnergySaid> : null}
            {state.guided ? null : (
              <div className={s.saveRow}>
                <Button
                  type="submit"
                  variant="primary"
                  className={cx(s.button)}
                  disabled={!form.changed || form.busy}
                >
                  {form.saving ? w.saving : w.save}
                </Button>
                <span role="status">{form.saved ? w.saved : form.changed ? w.unsaved : null}</span>
              </div>
            )}
          </form>
        ) : (
          <>
            <EnergyAnswers fields={form.fields} form={form.form} locale={o.locale} />
            <p className={s.quiet} style={{ marginTop: 12 }}>
              {w.ownerOnly}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
