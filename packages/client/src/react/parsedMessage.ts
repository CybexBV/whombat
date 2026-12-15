import { type Block, IncrementalMarkdownParser, parseMessage } from '@whombat/core';
import { useRef } from 'react';

interface ParsedMessageState {
  text: string;
  blocks: readonly Block[];
  parser: IncrementalMarkdownParser | null;
}

/**
 * Parses a chat message into Markdown blocks, reusing committed blocks incrementally while `text` grows
 * chunk by chunk (streaming replies or expanding a folded reply). Static messages that never grow stay on
 * a single `parseMessage` call without retaining an incremental parser in memory.
 */
export function useParsedMessage(text: string): readonly Block[] {
  const stateRef = useRef<ParsedMessageState | null>(null);
  const prev = stateRef.current;
  if (prev !== null && prev.text === text) return prev.blocks;

  if (prev !== null && prev.text.length > 0 && text.length > prev.text.length && text.startsWith(prev.text)) {
    let parser = prev.parser;
    if (parser === null) {
      parser = new IncrementalMarkdownParser();
      parser.update(prev.text);
    }
    const blocks = parser.append(text.slice(prev.text.length));
    stateRef.current = { text, blocks, parser };
    return blocks;
  }

  const blocks = parseMessage(text);
  stateRef.current = { text, blocks, parser: null };
  return blocks;
}
