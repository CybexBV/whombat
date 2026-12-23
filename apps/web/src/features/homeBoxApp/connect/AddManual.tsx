/**
 * Adding a device Home reads itself by its address (Shelly, Victron, HomeWizard, Menerga): Home looks at that one address
 * first and says what answered, then takes its name and room. A device with a password is asked for it at the end, in its
 * own field, which is emptied as it goes.
 */
import { type HomeViewOptions, homeBoxErrorText, type Maker } from '@whombat/client/home-box';
import {
  fillWords,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  manualProbeProblemText,
} from '@whombat/client/home-box-app';
import { useHomeDiscoveryAddManual } from '@whombat/client/home-box-app/react';
import { ChevronDown, CircleAlert, CircleCheck, Info } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import type { HomeBoxHere } from '../context';
import { SelectField, TextField, Tick, useHidden } from '../HomeConnectionParts';
import { AddressField } from './AddressField';
import s from './Connect.module.css';
import { ConnectedCard } from './Connected';
import { Busy, Button, LinkButton, Note, StepCard, useConnectFrame, useConnectWords } from './frame';
import { type ConnectPlace, useStepTrail } from './place';

const STEPS = ['where', 'check', 'done'] as const;
const GENERATIONS = [1, 2, 3, 4] as const;
type Seen = {
  address: string;
  model: string | null;
  generation: (typeof GENERATIONS)[number] | null;
  locked: boolean;
};

export function AddManual({
  here,
  place,
  maker,
  address,
  rooms,
  o,
  openDevice,
  close,
}: {
  here: HomeBoxHere;
  place: ConnectPlace;
  maker: Exclude<Maker, 'connector'>;
  /** Said already, so Home looks there at once. */
  address?: string | undefined;
  rooms: readonly { id: string; name: string }[];
  o: HomeViewOptions;
  openDevice: (device: string) => void;
  close: () => void;
}) {
  const frame = useConnectFrame();
  const w = useConnectWords();
  const dw = homeDiscoveryWords(o.locale);
  const { homeWizard } = homeDeviceSetupWords(o.locale);
  const call = useHomeDiscoveryAddManual(here.app);
  const [seen, see] = useState<Seen | null>(null);
  const [added, setAdded] = useState<{ id: string | null; name: string } | null>(null);
  const [problem, setProblem] = useState<{ code: string | null; text: string } | null>(null);
  const [more, setMore] = useState(false);
  const [generation, setGeneration] = useState('');
  const [sleeps, setSleeps] = useState(false);
  const [unit, setUnit] = useState('');
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [password, setPassword] = useState('');
  useHidden(() => setPassword(''));
  const step = added ? 'done' : seen ? 'check' : 'where';
  const ready = useStepTrail(place, STEPS, step, () => {
    setPassword('');
    see(null);
  });
  const typed = seen?.address ?? address ?? '';

  const input = (at: string, testOnly: boolean, secret = '') => ({
    maker,
    address: at,
    ...(name.trim() && !testOnly && { name: name.trim() }),
    ...(room && !testOnly && { room }),
    ...(maker === 'shelly' && {
      ...((generation || seen?.generation) && {
        generation: (Number(generation) || seen?.generation) as (typeof GENERATIONS)[number],
      }),
      ...(sleeps && { sleeps }),
    }),
    ...(maker === 'victron' && unit.trim() !== '' && { vebusUnit: Number(unit) }),
    ...(secret && { password: secret }),
    testOnly,
  });
  async function look(at: string) {
    if (call.isPending) return;
    setProblem(null);
    setPassword('');
    try {
      const out = await call.mutateAsync(input(at, true));
      // A device that asks for its password did answer: the field for it comes with the last step.
      const locked = out.problem === 'auth_required';
      if (!out.reachable && !locked) {
        const code = out.problem ?? 'unreachable';
        setProblem({ code, text: manualProbeProblemText(code, o.locale) });
        return;
      }
      see({ address: at, model: out.detectedModel, generation: out.detectedGeneration, locked });
    } catch (error) {
      setProblem({ code: null, text: homeBoxErrorText(error, { locale: o.locale }) });
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!seen || call.isPending) return;
    const secret = password;
    setPassword('');
    setProblem(null);
    try {
      const out = await call.mutateAsync(input(seen.address, false, secret));
      if (out.reachable && !out.problem)
        return setAdded({
          id: out.device?.id ?? null,
          name: out.device?.name ?? (name.trim() || seen.model || frame?.name || ''),
        });
      const code = out.problem ?? 'unreachable';
      setProblem({ code, text: manualProbeProblemText(code, o.locale) });
      if (code === 'auth_required') see({ ...seen, locked: true });
    } catch (error) {
      setProblem({ code: null, text: homeBoxErrorText(error, { locale: o.locale }) });
    }
  }
  const begun = useRef(false);
  // Where it is was the person's own press, on the page before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for that press
  useEffect(() => {
    if (!address || !ready || begun.current) return;
    const timer = setTimeout(() => {
      begun.current = true;
      void look(address);
    });
    return () => clearTimeout(timer);
  }, [address, ready]);

  if (added)
    return (
      <ConnectedCard name={added.name} close={close} data={{ 'data-home-discovery-manual': 'done' }}>
        {added.id ? (
          <Button onClick={() => openDevice(added.id as string)}>{w.found.open}</Button>
        ) : (
          <p className={s.mut}>{dw.knxConfigured}</p>
        )}
      </ConnectedCard>
    );
  const looking = call.isPending && !seen;
  return (
    <StepCard
      id={step}
      title={seen ? w.found.name : w.title.missing}
      step={seen ? 'check' : 'find'}
      lit={seen ? ['name'] : undefined}
      problem={problem?.code}
      address={typed}
      busy={call.isPending}
      data={{ 'data-home-discovery-manual': step }}
    >
      {problem ? (
        <Note
          icon={CircleAlert}
          tone="warn"
          role="alert"
          title={problem.code === 'local_api_disabled' ? problem.text : undefined}
        >
          {problem.code === 'local_api_disabled' ? homeWizard.text : problem.text}
        </Note>
      ) : null}
      {looking ? <Busy>{fillWords(w.found.looking, { address: typed })}</Busy> : null}
      {seen ? (
        <form className={s.part} onSubmit={(event) => void save(event)} autoComplete="off">
          <Note icon={CircleCheck} tone="ok" title={seen.model ?? frame?.name} data="seen">
            {seen.address}
          </Note>
          <div className={s.pair}>
            <TextField
              label={dw.manualName}
              maxLength={80}
              placeholder={seen.model ?? undefined}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            {rooms.length ? (
              <SelectField
                label={dw.manage.deviceRoom}
                value={room}
                onChange={(event) => setRoom(event.currentTarget.value)}
              >
                <option value="">{dw.noRoomOption}</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            {seen.locked ? (
              <TextField
                label={dw.passwordPlaceholder}
                hint={dw.needs.auth_password}
                type="password"
                autoComplete="off"
                data-1p-ignore=""
                data-lpignore="true"
                value={password}
                onChange={(event) => setPassword(event.currentTarget.value)}
              />
            ) : null}
          </div>
          <div className={s.actions}>
            <button type="submit" className={cx(s.button, s.primary)} disabled={call.isPending}>
              {call.isPending ? dw.adding : dw.manualAdd}
            </button>
            <Button
              disabled={call.isPending}
              onClick={() => {
                setPassword('');
                see(null);
              }}
            >
              {w.found.back}
            </Button>
          </div>
        </form>
      ) : (
        <AddressField
          key={typed}
          initial={typed}
          disabled={call.isPending}
          focus={!typed}
          onAddress={(at) => void look(at)}
        >
          {maker === 'shelly' || maker === 'victron' ? (
            <>
              <div>
                <LinkButton aria-expanded={more} onClick={() => setMore(!more)}>
                  {w.found.more}
                  <Icon icon={ChevronDown} size={16} className={more ? s.up : undefined} />
                </LinkButton>
              </div>
              {more && maker === 'shelly' ? (
                <>
                  <SelectField
                    label={dw.manualGeneration}
                    value={generation}
                    onChange={(event) => setGeneration(event.currentTarget.value)}
                  >
                    <option value="">{w.found.anyGeneration}</option>
                    {GENERATIONS.map((g) => (
                      <option key={g} value={g}>
                        Gen {g}
                      </option>
                    ))}
                  </SelectField>
                  <Tick label={dw.manualSleeps} checked={sleeps} onChange={setSleeps} />
                </>
              ) : null}
              {more && maker === 'victron' ? (
                <TextField
                  label={dw.manualVebusUnit}
                  inputMode="numeric"
                  placeholder="227"
                  value={unit}
                  onChange={(event) => setUnit(event.currentTarget.value.replace(/\D/g, ''))}
                />
              ) : null}
            </>
          ) : null}
        </AddressField>
      )}
      {maker === 'homewizard' && !seen && !problem && !frame?.page?.before ? (
        <Note icon={Info} title={homeWizard.title}>
          {homeWizard.text}
        </Note>
      ) : null}
    </StepCard>
  );
}
