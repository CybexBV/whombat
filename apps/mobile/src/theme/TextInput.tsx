/**
 * React Native's text field with the same cap on the person's system text size as `<Text>`: typed words grow with
 * large text up to 1.6×, so a field never outgrows the row or sheet around it. A screen may still pass its own
 * `maxFontSizeMultiplier`. Every field in the app comes from here (`test/dynamic-type.test.ts` checks).
 */
import { forwardRef } from 'react';
import { TextInput as NativeTextInput, type TextInputProps } from 'react-native';

export const TextInput = forwardRef<NativeTextInput, TextInputProps>(function TextInput(props, ref) {
  return <NativeTextInput maxFontSizeMultiplier={1.6} {...props} ref={ref} />;
});

/** The field's instance (`useRef<TextInput>(null)`), as React Native's own. */
export type TextInput = NativeTextInput;
