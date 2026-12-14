/**
 * The web app's English words for chat's panes and cards, canvases, the audit log and deploys that had stayed in the
 * screens' source, spread into `en.ts` (`nl-chat-work.ts` has their Dutch). A pair of its own keeps `en.ts` from
 * growing further.
 */
export const EN_CHAT_WORK = {
  // The side panes' names (their heading and what a screen reader calls the pane).
  'panes.thread': 'Thread',
  'panes.plan': 'Plan',
  'panes.plans': 'Plans',
  'panes.pinned': 'Pinned',
  // A software project's pane (its plan, shown as the whole project).
  'panes.project': 'Project',
  'plans.closeProject': 'Close project',
  'plans.projectRunsIn': '{agent} runs it in T3 Code',
  'plans.projectStep': 'Step {n} · {title}',
  // Canvases
  'canvases.title': 'Canvases',
  'canvases.count': { one: '{n} canvas in {burrow}.', other: '{n} canvases in {burrow}.' },
  'canvases.updated': 'updated {when}',
  // Audit log
  'audit.actor': 'Actor',
  'audit.only': 'Only',
  'audit.removeOnly': 'Remove filter: Only {name}',
  'audit.exportFailed': 'Couldn’t export the audit log. Try again in a moment.',
  // Deploys
  'deploys.loadMoreFailed': 'Couldn’t load more deploys. Try again in a moment.',
  // Messages and their attachments
  'messages.image': 'Image',
  'messages.imageOn': '{alt}, on {host}',
  'messages.opensInNewTab': '{host} (opens in a new tab)',
  'messages.download': 'Download',
  'messages.downloadName': 'Download {name}',
  'messages.downloadFailed': 'Couldn’t download {name}. Try again.',
  'messages.openName': 'Open {name}',
  'messages.open': 'Open',
  'messages.images': 'Images',
  'messages.files': 'Files',
  'messages.linkGoesTo': 'This link goes to {host}.',
  'messages.pagePreview': 'Page preview: {title}',
  'messages.diagramOf': 'Diagram: {title}',
  // Cards
  'cards.deployLine': 'Deploy: {service} to {environment}',
  'cards.tests': 'Tests',
  'cards.changes': 'Changes',
  'cards.project': 'Project',
  'cards.live': 'Live',
  'cards.run': 'Run #{number}: {title}',
  'cards.whatRunDid': 'What run #{number} did',
  'cards.choices': 'Choices',
  'cards.conditions': 'Conditions',
  'cards.approvalOf': 'Approval: {title}',
  'cards.receipts': 'Receipts',
  'cards.researchOf': 'Research: {topic}',
  'cards.fullAssessmentOf': 'Full assessment of {reference}',
  'cards.reviewOf': 'Review of {where}',
  'cards.detailsOf': 'Details of {reference}',
} as const;
