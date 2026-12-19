/**
 * What a T3 Code thread Whombat starts is told about subagents: when it may start them and how many write code at once.
 * Pure. These words go to the coding agent, never into the Chat.
 */

/** The words that say a thread may start subagents: a message that has them gets no second copy. */
export const SUBAGENT_MARK = 'You may start subagents.';

/**
 * When a lead thread starts subagents: only for sizeable, independent parts, with the shared files kept to itself.
 * Said outright, because a thread another agent started reads itself as a child that starts none unless its task says
 * so, and Codex starts subagents only when asked; and kept narrow, because Claude would otherwise delegate small work
 * too. Helpers that only read can't collide, so their number follows the work, with the model matched to each part;
 * code-writing ones share the test machines and nearby files, so `atOnce` caps them. With `sameAi` (the person's
 * “Helpers use the same AI”) every helper starts on the thread's own model instead of one matched to its part. Last, a command it leaves running
 * when its turn ends: T3 Code counts one the thread doesn't wait for as finished work, so the thread's end is told
 * before the command's and only Whombat's wait keeps it running.
 */
export function subagentRules(atOnce: number, sameAi = false): string[] {
  const models = sameAi
    ? 'Start every one on your own provider and model; a lower effort suits narrow, plain reading.'
    : 'Match the model to the part: a small, fast model for narrow, plain reading (one folder, one question), a strong one for what people use most and for anything that needs judgment across files.';
  return [
    'How to work:',
    '- You lead this and own the result. Read the code and plan the whole job first: what touches the same files, and what can be done side by side.',
    `- ${SUBAGENT_MARK} Give one a part only when it is sizeable and independent of the others: another screen, package or app, or wide reading across the code. Give each its goal, the files it may change (none for one that only reads) and what done means.`,
    `- Subagents that only read and report have no fixed number: one per real part of the work, never extra ones to look bigger. ${models} When there are more reports than you can check well, have a few strong subagents sort and check them first, so the claims that reach you are checked ones.`,
    `- At most ${atOnce} code-writing subagents at a time, each with a worktree of its own or files nobody else touches; you bring their work onto your branch yourself.`,
    '- Do small, sequential or same-file work yourself. Keep shared files (translations, help pages, migrations) to yourself: subagents tell you what they need there.',
    '- Don’t use subagents to re-check your own work. A review by another model you were asked for is different: run it as asked.',
    '- When you end a turn while a command you started still runs in the background (tests, a build, a deploy), first call `t3_background_wait` with its task id when you have that tool, so T3 Code wakes you when it ends.',
  ];
}
