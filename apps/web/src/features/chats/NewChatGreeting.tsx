/**
 * An empty new chat's greeting (docs/decisions/painted-dusty.md): Dusty standing, in the pose of the time of day. Where
 * the pane is wide he says what the box is for in a bubble beside him; where it is narrow (a phone, a slim window) he
 * stands above the same words as a plain line. It goes once the first question is sent, with the rest of the new chat.
 */

import { type FigurePose, figurePoseAt } from '@whombat/avatars/figures';
import { useState } from 'react';
import { DustyFigure } from '../../components/DustyFigure';
import styles from './NewChatGreeting.module.css';

export function NewChatGreeting({ says, line, pose }: { says: string; line: string; pose?: FigurePose }) {
  // The device's own clock, read when the new chat opens: the pose doesn't change while someone looks at it.
  const [hourPose] = useState(() => figurePoseAt(new Date().getHours()));
  const shown = pose ?? hourPose;
  return (
    <div className={styles.greeting} data-new-chat-greeting={shown}>
      <div className={styles.stage}>
        <DustyFigure pose={shown} className={styles.figure} />
        <p className={styles.says}>{says}</p>
      </div>
      <p className={styles.line}>{line}</p>
    </div>
  );
}
