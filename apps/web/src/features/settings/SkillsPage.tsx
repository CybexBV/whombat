/** Settings → Skills and prompts. */
import { useTheAgent } from '@whombat/client/react';
import { PromptsPart } from '../prompts/PromptsPart';
import { usePrompts } from '../prompts/usePrompts';
import { SkillsLibraryTab } from '../skills';
import { PartBody } from './PageParts';

/** Skills and prompts: the skills library, then your prompts where the Whombat has them (`#prompts`). */
export function SkillsPage({ burrow }: { burrow: string }) {
  const { words } = useTheAgent(burrow);
  const prompts = usePrompts(burrow);
  // Prompts show while the list is still being asked, so nothing jumps on a Whombat that has them.
  const without = prompts.known && !prompts.available;
  return (
    <PartBody>
      <SkillsLibraryTab burrow={burrow} agent={{ name: words.name }} />
      {without ? null : <PromptsPart burrow={burrow} />}
    </PartBody>
  );
}
