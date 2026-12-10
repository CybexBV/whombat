/**
 * Whombat boxes no longer pair directly with a Whombat Home box: Home boxes open independently on their own pages
 * (`/homebox/<key>`), so a Whombat's sidebar never shows a paired Home row.
 */
export function useHomePlace(): boolean {
  return false;
}
