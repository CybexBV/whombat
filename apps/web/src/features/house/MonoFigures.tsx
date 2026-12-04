import { monoFigureParts } from '@whombat/client/i18n';
import styles from './House.module.css';

/**
 * A figure in the mono font with its decimal comma and a lone zero in the sans font: DM Mono's comma reads as a gap
 * (“21 , 4”) and its slashed zero as “Ø” (“Ø kWh”).
 */
export function MonoFigures({ children }: { children: string }) {
  const parts = monoFigureParts(children);
  if (parts.length === 1 && !parts[0]?.plain) return <>{children}</>;
  return (
    <>
      {parts.map((part, i) =>
        part.plain ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one figure, in their order
          <span key={i} className={styles.plainMark}>
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
