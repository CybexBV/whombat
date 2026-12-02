/** What a person types, asked of the box once they pause: one search per word rather than one per letter. */
import { useEffect, useState } from 'react';

/** How long typing rests before a search is asked. */
export const TYPING_MS = 250;

/** `value` once it stayed the same for `ms`. */
export function useSettled<T>(value: T, ms = TYPING_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
