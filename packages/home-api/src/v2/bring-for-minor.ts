/**
 * What an app below Home API 2.62 hears (`bring-along.ts`, `discovery.ts`). `connectors.directory` and `assistant.choice` are
 * strict, so one new field would cost an older app the whole answer; the others lose theirs too, so nobody comes to rely on
 * a field their minor doesn't have.
 */
import type { AssistantChoiceOutput } from './assistant-choice.js';
import type { HomeCallName, HomeCallOutput } from './calls.js';
import type { ConnectorsDirectoryOutput } from './connector-directory.js';
import type { ConnectorsList } from './connectors.js';
import type { DiscoveryList } from './discovery.js';

function discovery({ networks: _networks, ...list }: DiscoveryList): DiscoveryList {
  return { ...list, items: list.items.map(({ family: _family, fit: _fit, ...item }) => item) };
}
function directory(page: ConnectorsDirectoryOutput): ConnectorsDirectoryOutput {
  return { ...page, families: page.families.map(({ tried: _tried, ...family }) => family) };
}
function connectors(list: ConnectorsList): ConnectorsList {
  if (!list.setup) return list;
  const { bring: _bring, ...setup } = list.setup;
  return { ...list, setup };
}
function choice(output: AssistantChoiceOutput): AssistantChoiceOutput {
  if (output.choice.kind !== 'chosen') return output;
  const { bring: _bring, ...chosen } = output.choice;
  return { ...output, choice: chosen };
}

export function answerBeforeBring<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  const as = <T>(value: T) => value as unknown as HomeCallOutput<N>;
  switch (call as HomeCallName) {
    case 'discovery':
    case 'discovery.scan':
      return as(discovery(given as unknown as DiscoveryList));
    case 'connectors.directory':
      return as(directory(given as unknown as ConnectorsDirectoryOutput));
    case 'connectors':
      return as(connectors(given as unknown as ConnectorsList));
    case 'assistant.choice':
      return as(choice(given as unknown as AssistantChoiceOutput));
    default:
      return given;
  }
}
