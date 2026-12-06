/**
 * The assistant's help with To do (English source): the row at the top of To do that asks the assistant to go through
 * it with the owner in their Chat, and the first message it sends there in the owner's own words. Kept in its own file
 * so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_ASSISTANT = {
  'fin.assist.title': '{agent} can go through these with you',
  'fin.assist.line': 'A few at a time, in your Chat. Your answers go on one card you check first.',
  'fin.assist.button': 'Ask {agent} to help',
  'fin.assist.first': 'Can you go through my To do in Finance with me? Ask me about a few things at a time.',
  'fin.assist.failed': 'That didn’t work. Try again.',
} as const;
