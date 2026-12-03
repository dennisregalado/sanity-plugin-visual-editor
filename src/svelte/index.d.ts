// Types for `index.js`. Imports only the package's public entry points (`../bar`, `../host`,
// `../sveltekit`), which sit next to this file in `dist`.
import type {Component} from 'svelte'

import type {mountPreviewBar, PreviewBarClientOptions} from '../bar'
import type {ConnectVisualEditorOptions, PreviewChange} from '../host'
import type {SvelteKitVisualEditorProps} from '../sveltekit'

export type VisualEditorProps = Partial<SvelteKitVisualEditorProps> & {
  /** Which edge the bar sits on. Default `'bottom'`. */
  position?: ConnectVisualEditorOptions['position']
  /** Called with each live change; defaults to `refreshAll()` (`invalidateAll()` on older Kit). */
  onLiveChange?: (change: PreviewChange) => void
}

/**
 * For the root `+layout.svelte`. With no props it reads `page.data.visualEditor`, which the root
 * `+layout.server.ts` sets: `({visualEditor: visualEditor.props(event)})`.
 */
export declare const VisualEditor: Component<VisualEditorProps>

export type PreviewBarFrameProps = {
  /** Default: the page's data (`export const load = visualEditor.loadBar`). */
  data?: Parameters<typeof mountPreviewBar>[1]
  options?: PreviewBarClientOptions
}

/** For `src/routes/__visual-editor/+page.svelte`. */
export declare const PreviewBarFrame: Component<PreviewBarFrameProps>
