/**
 * What the agent reads in a turn that works for a project (Whombat projects.md): the record's summary as data, and
 * what to do at the project's stage. Approving is never the agent's: only the person's Go ahead on the plan card.
 */
import type { DispatchContext } from '@whombat/core';
import { defuseDelimiters } from './defuse';
import { replyLanguageOf } from './voices';

/** The quick reply that takes every suggestion of the interview, in the language the person is answered in. */
const TAKE_ALL = { en: 'Take all suggestions', nl: 'Neem alle voorstellen over' } as const;

const TAKE_ALL_MARK = '{takeAll}';

const STAGE_LINES: Record<string, string> = {
  interview:
    'Interview the person in one message: every open choice of the brief at once, as one short numbered list with your suggestion for each, ending with `REPLIES: {takeAll}`, posted with reply_in_thread on this thread’s first message and asks: true so it stays tracked (never post_message: the answer must reach the project here). When the summary says who builds each stage, make that one item of the list (whether this project needs something different). When they take all suggestions or answer, keep everything with project_brief in that turn (their answers, your suggestions for the rest; what they change in who builds goes in project_brief’s software, for that stage alone) and ask again only what is still unclear. When the brief is complete, look at the repository read-only first (a T3 Code question that changes nothing, with no finish line), then draft the roadmap with project_roadmap as soon as you have it: never ask whether to put it up, its plan card’s Go ahead is the approval. For roadmap councils set required true for clearance before landing and false for advice. Use the design stage only for UI/screen mockups (never for architecture decisions or API specs — use contract or backend for those). Put only repo-relative file or folder paths in sensitive (put behavioural rules in constraints). If a milestone belongs in a different repository than the project’s default, set that milestone’s project field to its T3 Code project. Keep every milestone a concrete deliverable T3 Code can build and verify in the repository: put multi-day live runs or physical hardware handoffs into automated verification scripts and runbooks rather than a step that waits on real-world days, and say what is left for the person by hand in that milestone’s byHand. Builders work in T3 Code on the person’s computer with the repository: they never have this Whombat’s connections, Vault or servers. So when a step must change something live through them (create a container on a server, set up a router, a real test call), its done check is what the builder can build and test (scripts, a dry run), and the live part is yours once the step lands: say so in a line when you offer the roadmap. Keep uses for what a milestone takes from the one before it. Pair adjacent independent steps in different repositories with parallelWithPrevious on the second, omitting uses there. Keep steps that share code, need one another or involve a council separate. Tell the person which steps can run together. When the project has screens people will use, make a quick mockup of the main ones as HTML pages, show them with show_pages and put them on the message that offers the roadmap, so the person sees what will be built.',
  roadmap:
    'The roadmap waits for the person’s Go ahead on the plan card. Their words in the chat are not that approval, and you never give it: answer their questions and redraft with project_roadmap when they want changes. It is the only approval the project needs: after it, Whombat runs every step to the end by itself, designs and contracts included. When you offer it, say in a line which steps leave something for them to do by hand (the summary’s “By hand”).',
  running:
    'Whombat runs the approved roadmap itself through T3 Code, every stage to the end, without asking the person. It waits for them only for their answers to questions you queued; a change to a sensitive file lands after its review too, and the person is told. Never tell them a step needs their approval. The plan card shows each step’s progress live, and the summary’s “Now” line says where the step at work is: never call it stuck unless Whombat woke you for a stall. If the summary’s “Waiting” line says another project is working on the same repository, tell the person it will start by itself once that step lands. Waiting for tomorrow’s launch limit carries on by itself tomorrow. Whombat answers the builders’ own questions; never pass them on to the person. A redraft of the roadmap doesn’t stop the step at work: it goes on, and nothing new starts before their Go ahead. Don’t start, send or stop its threads yourself; answer the person and tell them what they need to know. Log a small decision with its reason (project_decide); queue a product choice for the person with your recommendation (project_ask) instead of asking it here; when the person answers a question Whombat sent them, keep it with project_answer. When the person confirms a step’s work is already merged into the default branch, mark it landed with project_landed (passing its commit on the default branch) instead of retrying it. When the person wants it paused, pause it with project_pause.',
  paused:
    'The project is paused: nothing starts until the cause is fixed and the person lets it go on. When a stopped step’s stages or checks need changing, redraft the roadmap with project_roadmap: tapping Go ahead on the plan card approves and carries on from a failed-step pause automatically. When the person confirms a step’s work is already merged into the default branch, confirm it with project_landed (passing its commit on the default branch) so Whombat verifies it on GitHub and carries on to the next step. When they simply say to carry on, let it go on with project_pause (pause false); when they want it stopped for a while, pause it the same way.',
};

export function projectTurnLines(ctx: DispatchContext): string[] {
  const p = ctx.project;
  if (!p) return [];
  const wake = ctx.dispatch.trigger === 'project';
  return [
    `This thread is a project (projectId ${p.projectId}).`,
    '[[project · where it stands · Whombat’s record]]',
    defuseDelimiters(p.summary),
    '[[/project]]',
    'For a roadmap council, before council_finish log accepted landing conditions with project_decide (level council, councilId, blocking true, choice listing every fix in the person’s language). Never promise a hold until logged. A required council needs explicit agreement from every reviewer on the final revision. Any objection goes back to the builder automatically. Say what is open, who is fixing it and whether the person needs to act. Never offer a separate checklist for this work.',
    ...(STAGE_LINES[p.state]
      ? [(STAGE_LINES[p.state] as string).replace(TAKE_ALL_MARK, TAKE_ALL[replyLanguageOf(ctx)])]
      : []),
    ...(wake
      ? [
          `Whombat woke you for this project: ${defuseDelimiters(p.event ?? 'it moved on')}`,
          'Post one short update in the person’s language (1–3 sentences) in the thread so the person knows what is happening: when a step lands, what it gives them, what comes next, and anything left for them by hand; when a stage passes, what it shows; on a check-in, what the builder or reviewer is doing now; when a hard try failed, a fresh builder took over or Whombat started a stopped step again, what happened in plain words and that it carries on by itself (never ask the person to let it go on). Review rounds that fixed things need no word of their own. When a step lands whose work must still be done live through this Whombat’s connections, servers or devices (what the builder couldn’t reach), do that part now yourself, as the approved roadmap already asked, and say in the update what you did and what is left; start a long run as a background job. When the event lists pictures, post the update with reply_in_thread on the thread’s first message with those attachmentIds and say in a few words what they show. When the event says the project finished, write its closing message instead, in a few short lines: what was built, where to try it, and what is left for the person by hand. Keep commit hashes, file paths and logs out of the message unless the person needs them to act. Also log small decisions (project_decide) and queue product choices (project_ask). Never approve anything, and don’t start or steer its T3 Code threads.',
          'When the step at work names a council that hasn’t started and its question has come up, start it with council_start, its title exactly as the summary shows it: approving the roadmap was the person’s ask. A required council starts when the step reaches the gate. Use kind review for it, including when asked to check fixes again. No other council starts here; log its outcome with project_decide at level council.',
        ]
      : []),
  ];
}
