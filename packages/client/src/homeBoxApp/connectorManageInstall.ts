import {
  type ConnectorSetup,
  type ConnectorSetupField,
  type DiscoveredDevice,
  DiscoveryList,
} from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import type { ConnectorManageField, connectorManageWords } from './connectorManage';
import { fillWords } from './words';

export type SetupPrompt = Extract<ConnectorSetup, { state: 'step' }>;

/** Home matches the equipment. Neither a brand nor a directory family is an install target. */
export function readyToInstall(item: DiscoveredDevice) {
  return (
    item.support === 'ready' &&
    (item.state === 'new' || item.state === 'needs_step') &&
    item.existingDevice === null &&
    item.category !== 'home_assistant' &&
    (item.maker === null || item.maker === 'connector')
  );
}

/** A newer sighting is fine. A different endpoint, hardware identity or setup requirement needs a fresh review. */
export async function discoveryStillMatches(home: HomeAppApi, item: DiscoveredDevice) {
  const seen = new Set<string>();
  let after: string | undefined;
  do {
    const page = DiscoveryList.parse(
      await home.call('discovery', { includeIgnored: false, ...(after ? { after } : {}) }),
    );
    const matches = page.items.filter((row) => row.id === item.id);
    const found = matches[0];
    if (found)
      return (
        matches.length === 1 &&
        readyToInstall(found) &&
        found.name === item.name &&
        found.brand === item.brand &&
        found.model === item.model &&
        found.maker === item.maker &&
        found.hardwareId === item.hardwareId &&
        found.address === item.address &&
        found.port === item.port &&
        found.via === item.via &&
        found.state === item.state &&
        found.needs === item.needs &&
        found.sleeps === item.sleeps &&
        found.generation === item.generation &&
        Date.parse(found.seenAt) >= Date.parse(item.seenAt) &&
        found.deviceKind === item.deviceKind &&
        found.category === item.category
      );
    if (!page.next || !page.items.length || seen.has(page.next)) return false;
    seen.add(page.next);
    after = page.next;
  } while (seen.size < 256);
  return false;
}

/** The catalogue can present several compatible connectors as a numbered choice before adding their own steps.
 * That choice alone can change the provisional connector and total. Never infer the choice from translated text. */
function choiceLimit(field: ConnectorSetupField) {
  if (field.key !== 'choice' || field.secret) return null;
  const upper = /^\^\[1-([2-9])\]\$$/.exec(field.pattern ?? '')?.[1];
  return upper ? Number(upper) : null;
}

export function nextSetup(previous: SetupPrompt | null, next: ConnectorSetup) {
  if (previous) {
    if (previous.setup !== next.setup) return false;
    const step = previous.step;
    const choosing =
      previous.index === 1 &&
      previous.of === 1 &&
      step.kind === 'fields' &&
      step.fields.length === 1 &&
      step.fields.every((field) => choiceLimit(field) !== null);
    if (!choosing) {
      if (
        next.connector.id !== previous.connector.id ||
        next.connector.version !== previous.connector.version
      )
        return false;
      if (next.state === 'step' && next.of !== previous.of) return false;
      if (next.state === 'done' && previous.index !== previous.of) return false;
    }
  }
  if (next.state === 'done') {
    if (!next.added.length || new Set(next.added.map((d) => d.id)).size !== next.added.length) return false;
    return next.added.every(
      (device) =>
        device.maker === 'connector' &&
        device.connector?.id === next.connector.id &&
        device.connector.version === next.connector.version,
    );
  }
  if (next.state === 'failed') return true;
  if (next.index !== (previous?.index ?? 0) + 1 || next.index > next.of) return false;
  const step = next.step;
  return step.kind !== 'fields' || new Set(step.fields.map((field) => field.key)).size === step.fields.length;
}

/** Recognise fixed digit counts locally. Leave arbitrary connector regexes to Home, off the app's UI thread. */
function digitsOf(field: ConnectorSetupField) {
  if (choiceLimit(field) !== null) return 1;
  const count = /^\^(?:\[0-9\]|\\d)\{([1-9]\d{0,2})\}\$$/.exec(field.pattern ?? '')?.[1];
  return count && Number(count) <= 256 ? Number(count) : undefined;
}

export function setupFields(
  { step }: SetupPrompt,
  w: ReturnType<typeof connectorManageWords>,
): ConnectorManageField[] {
  if (step.kind === 'code_on_device') {
    return [
      {
        key: 'code',
        label: fillWords(w.code, { digits: String(step.digits) }),
        secret: true,
        digits: step.digits,
        maxLength: step.digits,
      },
    ];
  }
  if (step.kind !== 'fields') return [];
  return step.fields.map((field) => {
    const digits = digitsOf(field);
    return { key: field.key, label: field.label, secret: field.secret, digits, maxLength: digits ?? 256 };
  });
}

/** Accept only answers belonging to the displayed prompt. Never carry extra fields over to a new step. */
export function validAnswers({ step }: SetupPrompt, answers: Record<string, string>) {
  const digitsFit = (key: string, digits?: number) => {
    const value = answers[key];
    return (
      Object.hasOwn(answers, key) &&
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 256 &&
      (!digits || (value.length === digits && /^[0-9]+$/.test(value)))
    );
  };
  const count = Object.keys(answers).length;
  if (step.kind === 'code_on_device') return count === 1 && digitsFit('code', step.digits);
  if (step.kind !== 'fields') return count === 0;
  return (
    count === step.fields.length &&
    step.fields.every((field) => {
      if (!digitsFit(field.key, digitsOf(field))) return false;
      const upper = choiceLimit(field);
      if (upper === null) return true;
      const choiceNumber = Number(answers[field.key]);
      return choiceNumber >= 1 && choiceNumber <= upper;
    })
  );
}
