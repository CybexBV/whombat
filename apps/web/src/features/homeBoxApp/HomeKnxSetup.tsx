import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeDiscoveryWords,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxSetupReview,
  type KnxSetupStatus,
  knxFeedbackText,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { useKnxSetup } from '@whombat/client/home-box-app/react';
import { Check, CircleAlert, CircleCheck, Info, Plus, Radar, RefreshCw } from 'lucide-react';
import { useEffect, useId, useMemo, useRef } from 'react';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { useWebI18n } from '../../i18n/provider';
import { HomeBrandMark } from '../homeBox/HomeBrandMark';
import hs from '../homeBox/Household.module.css';
import { Button, Card, MoreButton, Notice, Tag } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import s from './HomeKnxSetup.module.css';
import { dataType, type KnxFields, LightEditor, ProjectButton, roomLabel } from './HomeKnxSetupEditor';

interface Props {
  here: HomeBoxHere;
  discovery?: string | null | undefined;
  openDevice: (device: string) => void;
}

/** A discovery points out a row. Only a press can start a scan, a review or a change. */
export function HomeKnxSetup({ here, discovery, openDevice }: Props) {
  const k = useKnxSetup(here);
  const { tag } = useWebI18n();
  const w = useMemo(() => knxSetupWords(tag), [tag]);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const stage = k.review ? 'review' : k.draft ? 'edit' : 'setup';
  const previous = useRef(stage);
  useEffect(() => {
    // When controls are replaced, start at the new details, never at the confirmation button.
    if (previous.current !== stage && stage !== 'edit') heading.current?.focus();
    previous.current = stage;
  }, [stage]);

  useEffect(() => {
    // A long list of devices can put the result far above the button. Row errors get focus in the editor.
    if (k.notice && !k.issues.length) message.current?.scrollIntoView({ block: 'nearest' });
  }, [k.notice, k.issues.length]);

  const success = k.notice === 'saved' || k.notice === 'added' || k.notice === 'enabled';
  return (
    <section aria-labelledby={id} className={cx(hs.root, s.setup)} data-home-knx="">
      <h2 id={id} className={s.title} ref={heading} tabIndex={-1}>
        {w.title}
      </h2>
      <div ref={message} role="status" aria-atomic="true" className={s.status}>
        {k.access !== 'ready' && (
          <Notice
            icon={Info}
            action={
              k.access === 'failed' && (
                <Button icon={RefreshCw} disabled={!!k.busy} onClick={() => void k.refresh()}>
                  {w.refresh}
                </Button>
              )
            }
          >
            {w.access[k.access]}
          </Notice>
        )}
        {k.notice && (
          <Notice icon={success ? CircleCheck : CircleAlert} tone={success ? 'plain' : 'warn'}>
            {w.notice[k.notice]}
          </Notice>
        )}
        {k.busy && <span className={s.hint}>{w.busy[k.busy]}</span>}
      </div>
      {k.access === 'ready' &&
        k.status &&
        (k.review ? (
          <Review k={k} w={w} review={k.review} />
        ) : (
          <>
            <div className={s.panels}>
              <Interface k={k} w={w} status={k.status} discovery={discovery} />
              <Devices k={k} w={w} status={k.status} />
            </div>
            {k.draft && <LightEditor k={k} w={w} draft={k.draft} />}
            <Card title={w.lights} level={3}>
              {!k.status.lights.length && <p className={s.hint}>{w.empty}</p>}
              {k.status.lights.map((light) => (
                <MappedLight key={light.device} k={k} w={w} light={light} openDevice={openDevice} />
              ))}
            </Card>
          </>
        ))}
    </section>
  );
}

function Interface({
  k,
  w,
  status,
  discovery,
}: KnxFields & Pick<Props, 'discovery'> & { status: KnxSetupStatus }) {
  const { tag } = useWebI18n();
  const addressId = useId();
  const active = (address: string) => address === status.interface && status.tunnel !== 'off';
  return (
    <Card
      title={w.interface}
      level={3}
      extra={
        <Button icon={RefreshCw} disabled={!!k.busy} onClick={() => void k.refresh()}>
          {w.refresh}
        </Button>
      }
    >
      <div className={s.summary}>
        <HomeBrandMark maker="knx" kind="interface" tile />
        <div>
          {status.interface && <div className={s.mono}>{status.interface}</div>}
          <strong className={k.canMap ? s.connected : undefined}>{w.tunnel[status.tunnel]}</strong>
        </div>
      </div>
      <p className={s.hint}>{w.interfaceHint}</p>
      {!k.draft && (
        <>
          <div className={s.bar}>
            <div>
              {!!k.found.length && <h4 className={s.label}>{w.found}</h4>}
              {k.lastScanAt && (
                <time dateTime={k.lastScanAt} className={s.hint}>
                  {fillWords(homeDiscoveryWords(tag).lastScan, {
                    when: homeSince(k.lastScanAt, { locale: tag }),
                  })}
                </time>
              )}
            </div>
            <Button icon={Radar} disabled={!!k.busy} onClick={() => void k.scan()}>
              {w.scan}
            </Button>
          </div>
          {k.found.map((item) => (
            <div
              className={cx(s.bar, s.gateway)}
              key={item.id}
              aria-current={item.id === discovery || undefined}
            >
              <div>
                <strong>{item.name}</strong>
                <div className={s.hint}>
                  <span className={s.mono}>{item.address}</span>
                  {item.model && ` · ${item.model}`}
                </div>
              </div>
              <Button
                icon={item.id === discovery ? Check : undefined}
                label={`${w.reviewInterface} · ${item.name} · ${item.address}`}
                disabled={!!k.busy || active(item.address)}
                onClick={() => void k.previewInterface(item.id)}
              >
                {w.reviewInterface}
              </Button>
            </div>
          ))}
          <div className={s.manual}>
            <label className={s.field} htmlFor={addressId}>
              {w.address}
              <Input
                id={addressId}
                value={k.address}
                autoComplete="off"
                spellCheck={false}
                disabled={!!k.busy}
                onChange={(event) => k.setAddress(event.currentTarget.value)}
                invalid={k.notice === 'invalid_address'}
              />
            </label>
            <Button
              disabled={!!k.busy || !k.address.trim() || active(k.address.trim())}
              onClick={() => void k.previewInterface()}
            >
              {w.reviewInterface}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function Devices({ k, w, status }: KnxFields & { status: KnxSetupStatus }) {
  return (
    <Card title={w.devices} level={3}>
      <div className={s.summary}>
        <strong>{w.mapped(status.mapped)}</strong>
        <Tag>{w.imported(status.imported)}</Tag>
      </div>
      {status.imported > 0 && <p className={s.hint}>{w.importedHint}</p>}
      {k.canMap && !k.draft && (
        <div className={s.start}>
          <Button primary icon={Plus} disabled={!!k.busy} onClick={() => k.startManual()}>
            {w.manual}
          </Button>
          <p className={s.hint}>{w.ets.privacy}</p>
          <ProjectButton k={k} w={w} />
          {k.projectProblem && (
            <p role="alert" className={s.problem}>
              {w.ets.problem[k.projectProblem]}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

function LightDetails({ k, w, light }: KnxFields & { light: KnxLightDraft | KnxMappedLight }) {
  const room = k.rooms.find((entry) => entry.id === light.room);
  return (
    <div className={s.details}>
      <div>
        <strong>{light.name}</strong>
        <div className={s.hint}>{room ? roomLabel(room) : (light.room ?? w.noRoom)}</div>
      </div>
      <dl className={s.facts}>
        <div>
          <dt>{w.dpt}</dt>
          <dd>{dataType(w, light.dpt)}</dd>
        </div>
        <div>
          <dt>{w.feedback}</dt>
          <dd className={s.mono}>{light.feedback ?? '—'}</dd>
        </div>
        <div>
          <dt>{w.commandAddress}</dt>
          <dd className={light.command ? s.mono : undefined}>
            {light.command ?? ('control' in light ? '—' : w.noCommand)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function MappedLight({
  k,
  w,
  light,
  openDevice,
}: KnxFields & Pick<Props, 'openDevice'> & { light: KnxMappedLight }) {
  const { tag } = useWebI18n();
  const check =
    k.canMap &&
    !k.draft &&
    light.source !== 'imported' &&
    (light.control === 'waiting' || light.control === 'verified');
  return (
    <article className={s.item} aria-label={light.name}>
      <LightDetails k={k} w={w} light={light} />
      <div className={s.bar}>
        <div className={s.actions}>
          <Tag>{w.source[light.source]}</Tag>
          <span className={light.control === 'blocked' ? s.problem : s.hint}>{w.control[light.control]}</span>
        </div>
        <MoreButton disabled={!!k.busy} onClick={() => openDevice(light.device)}>
          {w.openDevice}
        </MoreButton>
      </div>
      {check && (
        <>
          <p className={s.hint}>{w.wall}</p>
          {k.feedback?.device === light.device && (
            <p role="status">
              {w.reading} · <strong>{knxFeedbackText(k.feedback.value, tag)}</strong>
            </p>
          )}
          <div className={s.actions}>
            <Button icon={RefreshCw} disabled={!!k.busy} onClick={() => void k.refreshFeedback(light.device)}>
              {w.refreshFeedback}
            </Button>
            {k.canEnable(light.device) && (
              <Button primary disabled={!!k.busy} onClick={() => void k.previewEnable(light.device)}>
                {w.reviewEnable}
              </Button>
            )}
          </div>
        </>
      )}
    </article>
  );
}

function Review({ k, w, review }: KnxFields & { review: KnxSetupReview }) {
  const { tag } = useWebI18n();
  const isInterface = review.kind === 'interface';
  const adding = review.kind === 'add';
  return (
    <Card
      title={isInterface ? w.reviewInterface : adding ? w.reviewAdd : w.reviewEnable}
      level={3}
      className={s.review}
    >
      {isInterface ? (
        <>
          <div className={s.item}>
            <strong>{w.chosen}</strong>
            {review.name && <span>{review.name}</span>}
            <span className={s.mono}>{review.address}</span>
            <p>{w.interfaceReview}</p>
          </div>
          {review.previous && review.previous !== review.address && (
            <Notice icon={CircleAlert} tone="warn">
              <strong>
                {w.previous} · <span className={s.mono}>{review.previous}</span>
              </strong>
              <span className={hs.small}>{w.replace}</span>
            </Notice>
          )}
        </>
      ) : adding ? (
        <>
          <Tag>{w.source[review.source]}</Tag>
          {review.lights.map((light) => (
            <div className={s.item} key={light.feedback}>
              <LightDetails k={k} w={w} light={light} />
            </div>
          ))}
          <p>{w.reviewHint}</p>
        </>
      ) : (
        <>
          <LightDetails k={k} w={w} light={review.light} />
          <p>
            {w.reading} · <strong>{knxFeedbackText(review.feedback.value, tag)}</strong>
          </p>
          <Notice icon={CircleAlert} tone="warn">
            {w.enableHint}
          </Notice>
        </>
      )}
      <p className={s.hint}>{w.expiry}</p>
      <div className={s.footer}>
        <Button disabled={!!k.busy} onClick={() => k.cancelReview()}>
          {adding ? w.back : w.cancel}
        </Button>
        <Button primary disabled={!!k.busy} onClick={() => void k.confirm()}>
          {isInterface ? w.saveInterface : adding ? w.confirmAdd(review.lights.length) : w.confirmEnable}
        </Button>
      </div>
    </Card>
  );
}
