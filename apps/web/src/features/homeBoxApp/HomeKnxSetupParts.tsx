/** What the KNX list, form and reviews share. */
import {
  type KnxDeviceDraft,
  type KnxDevicesWords,
  type KnxKind,
  type KnxMappedDevice,
  knxInvertWord,
  knxPointFields,
  knxReadingText,
} from '@whombat/client/home-box-app';
import type { KnxDevices } from '@whombat/client/home-box-app/react';
import {
  Blinds,
  CircleDot,
  Gauge,
  Heater,
  Lightbulb,
  type LucideIcon,
  Plug,
  Thermometer,
  X,
} from 'lucide-react';
import { useWebI18n } from '../../i18n/provider';
import { Button } from '../homeBox/householdParts';
import s from './HomeKnxSetup.module.css';
import d from './HomeKnxSetupDevices.module.css';
import { ProjectButton } from './HomeKnxSetupEditor';

export interface KnxForm {
  k: KnxDevices;
  w: KnxDevicesWords;
}

export const KIND_ICONS: Record<KnxKind, LucideIcon> = {
  light: Lightbulb,
  switch: Plug,
  blind: Blinds,
  thermostat: Thermometer,
  valve: Heater,
  sensor: Gauge,
  button: CircleDot,
};

/** The project a person opened, or the way to open one. Used in the list and in the form. */
export function ProjectLine({ k, w }: KnxForm) {
  return (
    <div className={d.project}>
      {k.project ? (
        <>
          <div className={d.bar}>
            <strong>{w.ets.open(k.project.groups.length)}</strong>
            <Button icon={X} disabled={!!k.busy} onClick={() => k.closeProject()}>
              {w.ets.close}
            </Button>
          </div>
          {k.project.skipped > 0 && <p className={s.hint}>{w.ets.skipped(k.project.skipped)}</p>}
        </>
      ) : (
        <>
          <ProjectButton k={k} label={w.ets.pick} />
          <p className={s.hint}>{w.ets.privacy}</p>
        </>
      )}
      {k.projectProblem && (
        <p role="alert" className={s.problem}>
          {w.ets.problem[k.projectProblem]}
        </p>
      )}
    </div>
  );
}

/** Each part with its addresses, and what it reads when Home has it. */
export function Facts({ w, device }: Pick<KnxForm, 'w'> & { device: KnxDeviceDraft | KnxMappedDevice }) {
  const { tag } = useWebI18n();
  if (device.kind === 'button')
    return (
      <dl className={d.facts}>
        {device.keys.map((key) => (
          <div key={key.key}>
            <dt>{key.name}</dt>
            <dd>
              <span>
                {w.key.send[key.sends]} <span className={s.mono}>{key.address}</span>
              </span>
              {key.invert && <span>{w.form.invert}</span>}
              {key.sends === 'scene' && key.scenes.length > 0 && (
                <span>{key.scenes.map((scene) => `${scene.number} ${scene.name}`).join(' · ')}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  return (
    <dl className={d.facts}>
      {device.points.map((p) => {
        const reading = 'reading' in p && p.reading ? knxReadingText(p, tag) : null;
        return (
          <div key={p.point}>
            <dt>{w.point[p.point]}</dt>
            <dd>
              {p.command && (
                <span>
                  {w.form.command} <span className={s.mono}>{p.command}</span>
                </span>
              )}
              {p.feedback && (
                <span>
                  {w.form.feedback} <span className={s.mono}>{p.feedback}</span>
                </span>
              )}
              {p.invert && <span>{knxInvertWord(p.point, w)}</span>}
              {!p.command && knxPointFields(p.point).includes('command') && (
                <span>{w.review.listenOnly}</span>
              )}
              {reading && (
                <span className={d.now}>
                  {w.reading}: {reading}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function Problem({ id, text }: { id?: string; text: string | null }) {
  if (!text) return null;
  return (
    <span id={id} className={d.problem}>
      {text}
    </span>
  );
}

export function Tick({
  id,
  label,
  on,
  set,
  disabled,
}: {
  id: string;
  label: string;
  on: boolean;
  set: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className={d.tick} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={(event) => set(event.currentTarget.checked)}
      />
      {label}
    </label>
  );
}
