import type { BranchTab } from '../../app/routing/search';
import { Tabs } from '../../components/Tabs';
import { useWebI18n } from '../../i18n/provider';

export interface BranchTabsProps {
  tab: BranchTab;
  /** Number of files changed, shown after "Files changed". */
  fileCount: number;
  onTabChange: (tab: BranchTab) => void;
  /** Id of the element the tabs control (the scrolling body). */
  panelId?: string;
}

/** "Conversation" / "Files changed 6" with the 2px ink underline on the current tab. */
export function BranchTabs({ tab, fileCount, onTabChange, panelId }: BranchTabsProps) {
  const { t } = useWebI18n();
  return (
    <Tabs
      label={t('branch.roomLabel')}
      idPrefix="branch-tab"
      panelId={panelId}
      value={tab}
      onChange={onTabChange}
      tabs={[
        { key: 'conversation', label: t('branch.conversation'), meta: '' },
        { key: 'files', label: t('branch.filesChanged'), meta: fileCount },
      ]}
    />
  );
}
