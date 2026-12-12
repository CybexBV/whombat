/**
 * The assistant's help with To do (English source): the row at the top of To do that asks the assistant to go through
 * it with the owner in their Chat, the first message it sends there in the owner's own words, and the question card it
 * shows there (`ChatQuestionCard.tsx`). Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_ASSISTANT = {
  'fin.assist.title': '{agent} can go through these with you',
  'fin.assist.line': 'A few at a time, in your Chat. What you answer is saved as you go.',
  'fin.assist.button': 'Ask {agent} to help',
  'fin.assist.first': 'Can you go through my To do in Finance with me? Show me what each question is about.',
  'fin.assist.firstIn':
    'Can you go through my To do in Finance for {selection} with me? Show me what each question is about.',
  'fin.assist.failed': 'That didn’t work. Try again.',
  'fin.chatq.eyebrow': 'Finance · To do',
  'fin.chatq.answered': 'Answered',
  'fin.chatq.toTodo': 'Open To do',
  'fin.chatq.openInFinance': 'Open in Finance',
  'fin.chatq.seeInvoice': 'See the invoice',
} as const;
