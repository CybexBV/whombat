import type { PixelEngine, PixelEngineSession } from './engine';
import type { PixelTool, SessionMode } from './model';
import type { PixelController, PixelPageRead } from './usePixelSession';

/** What every tool view gets from the workspace. */
export interface ToolProps {
  ctl: PixelController;
  session: PixelEngineSession;
  engine: PixelEngine;
  mode: SessionMode;
  read: () => PixelPageRead;
  /** The box's time zone, for times read from the phone. */
  timeZone: string;
  /** Go to another tool (an app's Update goes to Repair and updates with that app). */
  go: (tool: PixelTool, app?: string) => void;
  /** Ask for the screen to be shown (after opening a screen on the Pixel). */
  showScreen: () => void;
}
