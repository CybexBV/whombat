/** The link that opens To do one card at a time (`/finance/todo/review`), from To do and the Overview's *Start*. */
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { FinanceSearch } from './search';

/** The walk's address: one business (or what waits for one) as To do shows it. */
export const REVIEW_PATH = '/finance/todo/review';

/** A link that opens the walk, keeping the business. */
export function ReviewLink({
  search,
  className,
  children,
}: {
  search: FinanceSearch;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link to={REVIEW_PATH as never} search={search as never} className={className} data-todo-review-link="">
      {children}
    </Link>
  );
}
