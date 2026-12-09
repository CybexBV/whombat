/**
 * The assistant's parts of Settings, in one chunk with the servers' words they show: its name and face, AI and model,
 * what it may do, and the detail pages Memory, Looks ahead, the Council, Running and the AI on this Whombat.
 */
import type { SettingsDetail } from '@whombat/client';
import { AgentProfilePart, AiSignInPart } from '../agent/settings/AgentTab';
import { CouncilTab } from '../agent/settings/CouncilTab';
import { LooksAheadPart } from '../agent/settings/LooksAheadPart';
import { ModelTab } from '../agent/settings/ModelTab';
import { PermissionsTab } from '../agent/settings/PermissionsTab';
import { ProfileTab as AgentProfileTab } from '../agent/settings/ProfileTab';
import { ServicesTab } from '../agent/settings/ServicesTab';
import { YourAi } from '../ai/YourAi';
import { MemorySection } from '../memory/MemorySection';
import { NotesTab } from '../memory/NotesTab';

/** {Name}: its name and face. */
export function AssistantProfile({ burrow, label }: { burrow: string; label: string }) {
  return (
    <AgentProfilePart burrow={burrow} part="profile" label={label}>
      {(p) => <AgentProfileTab {...p} />}
    </AgentProfilePart>
  );
}

/** AI and model: the sign-in the assistant runs on and your Claude and ChatGPT sign-ins, then the model (`#model`). */
export function AiParts({ burrow, label }: { burrow: string; label: string }) {
  return (
    <>
      <AgentProfilePart burrow={burrow} part="ai" label={label}>
        {(p) => <AiSignInPart {...p} />}
      </AgentProfilePart>
      <AgentProfilePart burrow={burrow} part="model" label={label}>
        {(p) => <ModelTab {...p} />}
      </AgentProfilePart>
    </>
  );
}

/** What {Name} may do: every permission, the keys (`showKey` the one a skill's link asks for), the local network. */
export function MayPart({
  burrow,
  label,
  showKey,
}: {
  burrow: string;
  label: string;
  showKey: string | undefined;
}) {
  return (
    <AgentProfilePart burrow={burrow} part="may" label={label}>
      {(p) => <PermissionsTab {...p} showKey={showKey} />}
    </AgentProfilePart>
  );
}

/** The assistant's detail pages: the editor that was a page of its own, under its page's “Back to”. */
export function AgentDetail({
  burrow,
  detail,
  label,
}: {
  burrow: string;
  detail: Extract<SettingsDetail, 'memory' | 'ahead' | 'council' | 'machine' | 'running'>;
  label: string;
}) {
  switch (detail) {
    case 'memory':
      return (
        <AgentProfilePart burrow={burrow} part="memory" label={label}>
          {(p) => (
            <>
              {/* What it remembers about you, then the notes it reads in every chat: one place for what it knows. */}
              <MemorySection burrow={p.burrow} />
              <NotesTab {...p} />
            </>
          )}
        </AgentProfilePart>
      );
    case 'ahead':
      return <LooksAheadPart burrow={burrow} />;
    case 'council':
      return (
        <AgentProfilePart burrow={burrow} part="council" label={label}>
          {(p) => <CouncilTab {...p} />}
        </AgentProfilePart>
      );
    case 'machine':
      return <YourAi burrow={burrow} only="machine" />;
    case 'running':
      return (
        <AgentProfilePart burrow={burrow} part="running" label={label}>
          {(p) => <ServicesTab {...p} />}
        </AgentProfilePart>
      );
  }
}
