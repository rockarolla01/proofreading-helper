import type { Bridge } from '../../src/shared/ipc.js';

/** The part of CodeMirror's EditorView the tests use (exposed on `.source-editor` as `epwView`). */
interface TestEditorView {
  state: { sliceDoc(from?: number, to?: number): string; doc: { length: number }; selection: { main: { head: number; anchor: number } } };
  dispatch(spec: { selection?: { anchor: number; head?: number }; changes?: { from: number; to?: number; insert?: string }; scrollIntoView?: boolean }): void;
  focus(): void;
}

declare global {
  interface Window {
    epw: Bridge;
  }
  interface HTMLElement {
    epwView?: TestEditorView;
  }
}
