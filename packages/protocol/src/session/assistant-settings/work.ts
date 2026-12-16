import type { OperationName } from '../operations.js';
import type { AssistantSetting } from './types.js';
import { ask, change, guarded, NONE, never, read, typed } from './types.js';

/**
 * Servers and services, what Whombat watches, automations, schedules and website feedback. Work items (messages,
 * chats, runs, pull requests, files, feedback reports…) are not settings: the assistant has its own tools for them.
 */
export const WORK_SETTINGS = {
  'activity.list': NONE,

  'automations.acceptPlan': NONE,
  'automations.cancelRun': NONE,
  'automations.create': NONE,
  'automations.declinePlan': NONE,
  'automations.delete': ask('automations', 'Delete an automation'),
  'automations.discardDraft': NONE,
  'automations.export': NONE,
  'automations.get': read('automations', 'Read an automation and how it is set up'),
  'automations.list': read('automations', 'Read the automations and whether each is on'),
  'automations.pauseRun': NONE,
  'automations.publish': NONE,
  'automations.resumeRun': NONE,
  'automations.reviewStep': NONE,
  'automations.run': NONE,
  'automations.runNow': NONE,
  'automations.runs': read('automations', 'Read an automation’s recent runs and how each ended'),
  'automations.samples': NONE,
  'automations.saveDraft': NONE,
  'automations.setEnabled': change('automations', 'Turn an automation on or off'),
  // What an automation may do widens what the assistant does when it runs: the person's yes on a card, every time.
  'automations.setKeys': ask('automations', 'Choose what an automation may do'),
  'automations.templates': NONE,
  // Its address and secret are shown once, so the person does it on the page.
  'automations.webhook': never('automations', 'Turn an automation’s web address on or off'),

  'canvases.addComment': NONE,

  'canvases.collabToken': NONE,
  'canvases.content': NONE,
  'canvases.create': NONE,
  'canvases.get': NONE,
  'canvases.list': NONE,
  'canvases.resolveComment': NONE,

  'changes.list': NONE,
  'changes.undo': NONE,

  // Which AI answers in a chat is the one setting of the chat ops.
  'chats.archive': NONE,
  'chats.clear': NONE,
  'chats.list': NONE,
  'chats.markUnread': NONE,
  'chats.place': NONE,
  'chats.readThread': NONE,
  'chats.rename': NONE,
  'chats.renameThread': NONE,
  'chats.retitleThread': NONE,
  'chats.runtime': read('agent.ai', 'Read which AI answers in Chat and which models are ready'),
  'chats.setThreadRuntime': ask('agent.ai', 'Choose which AI answers in a chat thread'),
  'chats.settle': NONE,
  'chats.settleFinished': NONE,
  'chats.start': NONE,
  'chats.threads': NONE,
  'chats.unarchive': NONE,
  'chats.unread': NONE,

  // Channels are rooms like Chat: the assistant has its own tools there. It renames one as the owner asks; making one
  // (who sees it: everyone unless it says otherwise) and archiving it ask.
  'channels.create': ask('you.people', 'Make a channel'),
  'channels.delete': ask('you.people', 'Delete a channel for good'),
  'channels.list': NONE,
  'channels.markUnread': NONE,
  'channels.people': NONE,
  'channels.readThread': NONE,
  'channels.renameThread': NONE,
  'channels.retitleThread': NONE,
  'channels.settle': NONE,
  'channels.setNotify': change('you.notifications', 'Choose how a channel notifies you'),
  'channels.threads': NONE,
  'channels.unread': NONE,
  'channels.update': guarded(change('you.people', 'Rename, set up or archive a channel'), {
    'body.archived': 'ask',
    'body.visibility': 'ask',
    'body.memberIds': 'ask',
  }),

  // Links are made through `share_link`, on the person's yes. Reading them is a setting of Shared links; stopping one
  // or all of them ends a link someone may be reading, so it asks.
  'shares.create': NONE,
  'shares.list': read('you.links', 'Read the pages and files shared by link'),
  'shares.preview': NONE,
  'shares.stop': ask('you.links', 'Stop a shared link'),
  'shares.stopAll': ask('you.links', 'Stop every shared link'),
  // Reports to the Whombat Team: the assistant drafts one with its own tool and the person sends it; it never reads the
  // team's words through these.
  'teamReports.act': NONE,
  'teamReports.create': NONE,
  'teamReports.draft': NONE,
  'teamReports.get': NONE,
  'teamReports.list': NONE,
  'teamReports.reply': NONE,

  // The person's prompts (Whombat prompts.md): the assistant keeps and changes them on the person's word; using one is
  // the person's own press, and removing asks first.
  'prompts.list': read('you.prompts', 'Read your prompts: their titles, words and where each ran'),
  'prompts.create': change('you.prompts', 'Keep words as a prompt, under a title'),
  'prompts.save': change(
    'you.prompts',
    'Change a prompt: its title, words, whether it is for a repository, its AI',
  ),
  'prompts.remove': ask('you.prompts', 'Remove a prompt'),
  'prompts.restore': ask('you.prompts', 'Bring back the prompts Whombat shipped, as shipped'),
  'prompts.projects': NONE,
  'prompts.parts': NONE,
  'prompts.lookAtParts': NONE,
  'prompts.use': NONE,
  'prompts.run': NONE,
  'councils.goAhead': NONE,
  'councils.stop': NONE,
  'delegations.pick': NONE,
  'delegations.start': NONE,
  'delegations.stopTask': NONE,
  'delegations.setAi': NONE,
  'delegations.models': NONE,
  'delegations.stop': NONE,
  // The council is T3 Code's council skill: nothing to choose in Whombat (older apps may still save; it has no effect).
  'councils.resetSetup': NONE,
  'councils.saveSetup': NONE,
  'councils.setup': read('agent.council', 'Read the council: who sits on it, with which model and effort'),
  // Software development is the owner's to set: the assistant reads it, and a change it suggests waits for their yes.
  'software.get': read('dev.software', 'Read which AI builds and reviews each kind of coding work'),
  'software.setOn': ask('dev.software', 'Turn software development on or off'),
  'software.save': ask('dev.software', 'Change which AI builds and reviews each kind of coding work'),
  // The Projects place: the assistant has its own project tools; a project's settings are the owner's, as Settings'.
  'codeProjects.answer': NONE,
  'codeProjects.chat': NONE,
  'codeProjects.schedule': ask(
    'dev.software',
    'Set hours and parallel limits for approved work in a project queue',
  ),
  'codeProjects.manage': NONE,
  'codeProjects.morning': NONE,
  'codeProjects.visit': NONE,
  'codeProjects.favorite': NONE,
  'codeProjects.get': NONE,
  'codeProjects.hand': NONE,
  'codeProjects.list': NONE,
  'codeProjects.settings': read('dev.software', 'Read a project’s own models, council and finish line'),
  'codeProjects.saveSettings': ask('dev.software', 'Change a project’s own models, council and finish line'),
  'codeProjects.settle': NONE,
  'codeProjects.tile': NONE,

  'conversations.bootstrap': NONE,
  'conversations.get': NONE,
  'conversations.handoffActivity': NONE,
  'conversations.handoffAnswer': NONE,
  'conversations.handoffConfigure': NONE,
  'conversations.handoffQueue': NONE,
  'conversations.handoffQueueItem': NONE,
  'conversations.handoffSend': NONE,
  'conversations.handoffStop': NONE,
  'conversations.handoffs': NONE,
  // The assistant pauses a project with its own project tool, in the person's turn.
  'conversations.projectControl': NONE,
  'conversations.list': NONE,
  'conversations.markRead': NONE,
  'conversations.pins': NONE,
  'conversations.setNotify': change('you.notifications', 'Choose how a conversation notifies you'),
  'conversations.update': NONE,

  'deployments.environments': NONE,
  'deployments.list': NONE,

  'deviceSkills.decide': never('overview', 'Choose what a device connection may do and switch it on'),
  'deviceSkills.decline': never('overview', 'Decline a proposed device connection'),

  'dispatches.cancel': NONE,
  'dispatches.retry': NONE,

  'feedback.createIntegration': change('advanced.feedback', 'Add a website that sends feedback'),
  'feedback.decide': NONE,
  'feedback.getIntegration': read('advanced.feedback', 'Read a website’s feedback setup'),
  'feedback.getReport': NONE,
  'feedback.listIntegrations': read('advanced.feedback', 'Read the websites that send feedback'),
  'feedback.redactReport': NONE,
  'feedback.requestHandoff': NONE,
  'feedback.retryAssessment': NONE,
  'feedback.setAssessment': change('advanced.feedback', 'Pause or resume assessing feedback automatically'),
  'feedback.setIntake': change('advanced.feedback', 'Turn feedback intake on or off'),
  'feedback.setReportStatus': NONE,
  'feedback.updateIntegration': change('advanced.feedback', 'Change a website’s feedback setup'),

  'files.list': NONE,
  'files.remove': NONE,
  'files.save': NONE,
  'files.summary': NONE,
  'files.update': NONE,

  'home.overview': NONE,
  'home.shell': NONE,

  'hosts.ackAlert': change('overview', 'Acknowledge or snooze a server alert'),
  'hosts.addressChange': read(
    'overview',
    'Read whether this Whombat’s address changed and who hasn’t found it',
  ),
  'hosts.agentSettings': read('overview', 'Read whether server agents update by themselves'),
  // Enrolling a server, its sign-in console and its install are flows the person walks through.
  'hosts.approveEnrollment': NONE,
  'hosts.closeConsole': NONE,
  // What a check looks at, and switching it off, ask: Whombat would look somewhere else, or stop watching.
  'hosts.createCheck': guarded(change('overview', 'Add a check on a server or website'), {
    'body.target': 'ask',
  }),
  'hosts.createConsole': NONE,
  'hosts.createEnrollment': NONE,
  'hosts.createMaintenance': change('overview', 'Mute server alerts for a while'),
  // On-request disk breakdown: the assistant has its own tool (server_disk_usage).
  'hosts.diskUsage': NONE,
  'hosts.fleet': read('overview', 'Read all servers and how they are doing'),
  'hosts.getGuest': read('overview', 'Read a virtual machine or container'),
  'hosts.getInstall': NONE,
  'hosts.getRepoint': NONE,
  'hosts.getServer': read('overview', 'Read a server and how it is doing'),
  'hosts.getTask': read('overview', 'Read how a server task went'),
  'hosts.guestAction': ask('overview', 'Start, stop, restart or snapshot a virtual machine or container'),
  'hosts.guestMetrics': read('overview', 'Read a guest’s charts'),
  'hosts.inspect': read('overview', 'Look inside a server: services, disks, network and more'),
  'hosts.listAlerts': read('overview', 'Read the server alerts'),
  // The single-check answer can include the heartbeat credential.
  'hosts.getCheck': NONE,
  'hosts.listChecks': read('overview', 'Read the checks on servers and websites'),
  'hosts.listEnrollments': NONE,
  'hosts.listGuests': read('overview', 'Read the virtual machines and containers of a server'),
  'hosts.listMaintenance': read('overview', 'Read when server alerts are muted'),
  'hosts.manage': ask('overview', 'Change a Proxmox, Incus, unRAID or KVM server or guest'),
  'hosts.manageRead': read('overview', 'Read a guest’s settings, backups, storage and tasks'),
  'hosts.rejectEnrollment': NONE,
  'hosts.removeCheck': ask('overview', 'Remove a check'),
  'hosts.removeMaintenance': ask('overview', 'Remove a muted period for server alerts'),
  'hosts.removeServer': ask('overview', 'Remove a server from Whombat'),
  'hosts.repoint': NONE,
  // A Mac's screen: the assistant has its own tools for it (mac_screen, mac_ui).
  'hosts.screen': NONE,
  'hosts.screenLook': NONE,
  'hosts.findMy': NONE,
  'hosts.findMyRefresh': NONE,
  'hosts.findMyExact': NONE,
  'hosts.findMyMap': NONE,
  'hosts.findMyPicture': NONE,
  'hosts.serverAction': ask('overview', 'Restart or shut down a server'),
  'hosts.serverMetrics': read('overview', 'Read a server’s charts'),
  'hosts.serverSettings': read('overview', 'Read a server’s group, place and remote-control switches'),
  // Signs in with a Vault entry the assistant names, or a password the person types on the card.
  'hosts.startInstall': typed('overview', 'Set up a server by signing in to it once', {
    'body.auth.password': ['password', 'optional'],
  }),
  'hosts.status': read('overview', 'Read how the servers are doing'),
  'hosts.unackAlert': ask('overview', 'Take back an acknowledged or snoozed server alert'),
  'hosts.updateAgent': ask('overview', 'Update a server’s agent now'),
  'hosts.updateAgentSettings': ask('overview', 'Keep server agents up to date by themselves, or stop'),
  'hosts.updateCheck': guarded(change('overview', 'Change a check or switch it off'), {
    'body.target': 'ask',
    'body.enabled': 'ask',
  }),
  // Its switches include letting Whombat restart the server.
  'hosts.updateServer': ask(
    'overview',
    'Rename a server or change its group, place, parent or remote-control switches',
  ),

  'looks.fix': NONE,
  'looks.get': NONE,
  'looks.handle': NONE,

  'messages.delete': NONE,
  'messages.edit': NONE,
  'messages.get': NONE,
  'messages.list': NONE,
  'messages.jobAnswers': NONE,
  'messages.more': NONE,
  'messages.ignore': NONE,
  'messages.decideHomeBoxDraft': NONE,
  'messages.pin': NONE,
  'messages.react': NONE,
  'messages.send': NONE,
  'messages.thread': NONE,

  'needsYou.discuss': NONE,
  'needsYou.ignore': NONE,
  'needsYou.snooze': NONE,

  'plans.addStep': NONE,
  'plans.create': NONE,
  'plans.createCanvas': NONE,
  'plans.get': NONE,
  'plans.list': NONE,
  'plans.removeStep': NONE,
  'plans.startStep': NONE,
  'plans.update': NONE,
  'plans.updateStep': NONE,

  'prs.file': NONE,
  'prs.get': NONE,
  'prs.list': NONE,
  'prs.merge': NONE,

  'runs.get': NONE,
  'runs.list': NONE,
  'runs.log': NONE,
  'runs.pause': NONE,
  'runs.resume': NONE,
  'runs.retry': NONE,
  'runs.takeOver': NONE,

  'schedules.list': read('advanced.schedules', 'Read what the assistant does on a schedule'),
  'schedules.pause': change('advanced.schedules', 'Pause a schedule'),
  'schedules.remove': ask('advanced.schedules', 'End a schedule for good'),
  'schedules.resume': change('advanced.schedules', 'Resume a paused schedule'),

  'search.ask': NONE,
  'search.getAnswer': NONE,
  'search.postAnswer': NONE,
  'search.query': NONE,

  'things.action': ask('overview', 'Change a service’s setting, or run an action on it like Restart'),
  // Keeping something quiet is the person's word: the assistant has `quiet_until`, which acts only on it.
  'things.endQuiet': NONE,
  'things.keepQuiet': NONE,
  'things.page': read('overview', 'Read how a connection or device is doing'),
  'things.quiet': change('overview', 'Ignore or snooze a Worth a look line'),
  // The assistant uses watch_checks on the person's word.
  'things.setWatchLimit': NONE,
  'things.cancelWatch': NONE,
  'things.setWatch': change('overview', 'Stop or start watching a check on a connection or device'),
  'things.watch': read('overview', 'Read what Whombat watches on a connection or device'),
  'things.history': read('overview', 'Read what went wrong with a server, connection or device lately'),
  'things.exposure': read('overview', 'Read what the internet can reach'),
  // A settings copy is the person's own file to download; the assistant reads what changed with what_changed.
  'things.settingsCopy': NONE,

  'tracker.decide': NONE,
  'tracker.item': NONE,
  'tracker.update': NONE,

  'uploads.create': NONE,
  'uploads.discard': NONE,

  'watch.acknowledge': NONE,
  'watch.list': NONE,

  'work.needsYou': NONE,
  'work.overview': NONE,
} as const satisfies Partial<Record<OperationName, AssistantSetting>>;
