import { useSearch } from '@tanstack/react-router';
import { createContext, useContext } from 'react';
import type { FinanceSearch } from './search';

/** In Chat the question's selection is on its card. In Finance it is in the address. */
export const QuestionSearch = createContext<FinanceSearch | null>(null);
export function useReviewSearch() {
  const selected = useContext(QuestionSearch);
  const route = useSearch({ strict: false }) as FinanceSearch;
  return selected ?? route;
}
