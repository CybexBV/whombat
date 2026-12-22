/** The last look before Home saves something: only what the box itself sent back can be confirmed here. */
import {
  fillWords,
  type KnxDevicesReview,
  type KnxMappedDevice,
  knxPointNames,
  knxReadingText,
  knxSetupWords,
  knxSharedLines,
  knxUnseenBlind,
} from '@whombat/client/home-box-app';
import { CircleAlert, Info } from 'lucide-react';
import { useId } from 'react';
import { useWebI18n } from '../../i18n/provider';
import hs from '../homeBox/Household.module.css';
import { Button, Card, Mark, Notice } from '../homeBox/householdParts';
import s from './HomeKnxSetup.module.css';
import d from './HomeKnxSetupDevices.module.css';
import { roomLabel } from './HomeKnxSetupEditor';
import { Facts, KIND_ICONS, type KnxForm, Tick } from './HomeKnxSetupParts';

function DeviceHead({ k, w, device }: KnxForm & { device: Pick<KnxMappedDevice, 'kind' | 'name' | 'room'> }) {
  const room = k.rooms.find((one) => one.id === device.room);
  return (
    <div className={d.reviewHead}>
      <Mark icon={KIND_ICONS[device.kind]} />
      <span className={d.words}>
        <strong>{device.name}</strong>
        <small className={s.hint}>{`${w.kind[device.kind]} · ${room ? roomLabel(room) : w.noRoom}`}</small>
      </span>
    </div>
  );
}

function Shared({ k, w, review, index }: KnxForm & { review: KnxDevicesReview; index: number }) {
  if (!('shared' in review)) return null;
  const lines = knxSharedLines(review.shared, k.status, w, k.draft?.base?.device).filter(
    (line) => line.index === index,
  );
  if (!lines.length) return null;
  return (
    <Notice icon={Info}>
      {lines.map((line) => (
        <span key={line.key} className={d.line}>
          {line.text}
        </span>
      ))}
    </Notice>
  );
}

export function DevicesReview({ k, w, review }: KnxForm & { review: KnxDevicesReview }) {
  const { tag } = useWebI18n();
  const id = useId();
  const sw = knxSetupWords(tag);
  const titles = {
    interface: sw.reviewInterface,
    add: w.review.add,
    change: w.review.change,
    enable: w.review.enable,
    disable: w.review.disable,
    remove:
      'device' in review && typeof review.device !== 'string'
        ? fillWords(w.review.remove, { name: review.device.name })
        : '',
  };
  const confirms = {
    interface: sw.saveInterface,
    add: review.kind === 'add' ? w.review.confirmAdd(review.devices.length) : '',
    change: w.review.confirmChange,
    enable: w.review.confirmEnable,
    disable: w.review.confirmDisable,
    remove: w.review.confirmRemove,
  };
  const used = 'used' in review ? review.used : 0;
  return (
    <Card title={titles[review.kind]} level={3} className={s.review} data="knx-review">
      {review.kind === 'interface' && (
        <>
          <div className={s.item}>
            <strong>{sw.chosen}</strong>
            {review.name && <span>{review.name}</span>}
            <span className={s.mono}>{review.address}</span>
            <p>{sw.interfaceReview}</p>
          </div>
          {review.previous && review.previous !== review.address && (
            <Notice icon={CircleAlert} tone="warn">
              <strong>
                {sw.previous} · <span className={s.mono}>{review.previous}</span>
              </strong>
              <span className={hs.small}>{w.replace}</span>
            </Notice>
          )}
        </>
      )}
      {review.kind === 'add' && (
        <>
          {review.devices.map((device, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a new device has no id yet, and the review never reorders.
            <div key={index} className={s.item}>
              <DeviceHead k={k} w={w} device={device} />
              <Facts w={w} device={device} />
              <Shared k={k} w={w} review={review} index={index} />
            </div>
          ))}
          <p>{w.review.addHint}</p>
        </>
      )}
      {review.kind === 'change' && (
        <div className={s.item}>
          <DeviceHead k={k} w={w} device={review.to} />
          <Facts w={w} device={review.to} />
          <Shared k={k} w={w} review={review} index={0} />
          <p>
            {review.again.length
              ? `${w.review.changeHint} ${fillWords(w.review.changeAgain, { points: knxPointNames(review.again, w) })}`
              : w.review.changeNone}
          </p>
        </div>
      )}
      {review.kind === 'enable' && (
        <div className={s.item}>
          <DeviceHead k={k} w={w} device={review.device} />
          <fieldset className={d.ticks} disabled={!!k.busy}>
            <legend>{w.review.enablePoints}</legend>
            {review.device.kind !== 'button' &&
              review.device.points
                .filter((p) => review.offered.includes(p.point))
                .map((p) => (
                  <div key={p.point} className={d.tickRow}>
                    <Tick
                      id={`${id}-${p.point}`}
                      label={w.point[p.point]}
                      on={review.points.includes(p.point)}
                      set={(on) => void k.choosePoint(p.point, on)}
                    />
                    <span className={s.hint}>
                      {w.form.command} <span className={s.mono}>{p.command}</span>
                      {p.feedback && (
                        <>
                          {' · '}
                          {w.form.feedback} <span className={s.mono}>{p.feedback}</span>
                        </>
                      )}
                      {p.reading && ` · ${w.reading}: ${knxReadingText(p, tag)}`}
                    </span>
                  </div>
                ))}
          </fieldset>
          {review.device.kind !== 'button' && knxUnseenBlind(review.device.kind, review.device.points) && (
            <Notice icon={Info}>{w.review.blindNote}</Notice>
          )}
          <Notice icon={CircleAlert} tone="warn">
            {w.review.enableHint}
          </Notice>
        </div>
      )}
      {(review.kind === 'disable' || review.kind === 'remove') && (
        <div className={s.item}>
          <DeviceHead k={k} w={w} device={review.device} />
          {review.kind === 'disable' && <Facts w={w} device={review.device} />}
          <p>{review.kind === 'disable' ? w.review.disableHint : w.review.removeHint}</p>
        </div>
      )}
      {used > 0 && (
        <Notice icon={CircleAlert} tone="warn">
          {w.review.used(used)}
        </Notice>
      )}
      <p className={s.hint}>{w.review.expiry}</p>
      <div className={s.footer}>
        <Button disabled={!!k.busy} onClick={() => k.cancelReview()}>
          {k.draft ? w.back : w.cancel}
        </Button>
        <Button
          primary
          disabled={!!k.busy || (review.kind === 'enable' && !review.points.length)}
          onClick={() => void k.confirm()}
        >
          {confirms[review.kind]}
        </Button>
      </div>
    </Card>
  );
}
