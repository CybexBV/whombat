import { useDeviceGuide } from '@whombat/client/home-box-app/react';
import type { HomeBoxHere } from '../context';
import s from './Connect.module.css';
import d from './DeviceGuide.module.css';
import { Button } from './frame';

export function DeviceGuide({
  here,
  device,
  locale,
  auto = false,
  name,
}: {
  here: HomeBoxHere;
  device: string;
  locale?: string | null | undefined;
  auto?: boolean;
  name?: string;
}) {
  const step = useDeviceGuide(here, device, locale, auto);
  if (!step) return null;
  return (
    <section className={d.guide} data-home-device-guide="" aria-live="polite">
      {step.lines.map((line, i) => (
        <p key={line} className={i === 0 ? s.h3 : s.mut}>
          {line}
        </p>
      ))}
      {step.groups.map((group) => (
        <div key={group.title || group.choices[0]?.label} className={d.group}>
          {group.title ? <p className={s.h3}>{group.title}</p> : null}
          <div className={d.actions}>
            {group.choices.map((c) => (
              <Button key={c.label} onClick={c.press}>
                {!step.lines.length && name ? [c.label, name].join(' · ') : c.label}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
