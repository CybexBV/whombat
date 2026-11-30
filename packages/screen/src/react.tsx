/**
 * `@whombat/screen/react`: the screen drawn with React DOM (DK-141) — `<Screen>` with its top bar, pages, edge, modal and
 * a widget opened big; `<WidgetView>` in every form; `<AttentionModal>`; and the pieces the editor draws with (`Cells`,
 * `WidgetBox`, `FittedScreen`, `WidgetPreview`). Colours and fonts come from `@whombat/tokens`' CSS variables, drawn inside
 * `data-theme="dark"`: the host loads the tokens' CSS and the fonts.
 */
export {
  type AskButton,
  type AskView,
  AttentionModal,
} from './AttentionModal';
export { EnvProvider, Face, Mark } from './parts';
export {
  ChipIcon,
  FittedScreen,
  Screen,
  ScreenChip,
  type ScreenProps,
  WidgetBox,
  WidgetPreview,
} from './Screen';
export { WidgetView } from './WidgetView';
