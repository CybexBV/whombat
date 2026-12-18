/**
 * What an app gives App.tsx to draw (docs/decisions/product-apps.md): Whombat and Whombat Home are built from this one
 * project, each with only its own code. App.tsx asks the one its build is for (`boot/whombat.tsx`, `boot/home.tsx`)
 * before it loads anything of either.
 */
import type { ComponentType } from 'react';

export interface ProductStart {
  /** The app, inside App.tsx's providers and its last-resort page boundary. */
  Body: ComponentType;
  /** Drawn beside the app, over whatever screen is open (Whombat's newer-app prompt, Home's widget taps). */
  Beside: ComponentType | null;
}
