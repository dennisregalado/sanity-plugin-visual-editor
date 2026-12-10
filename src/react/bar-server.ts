/**
 * What `react`'s `import('#visual-editor-bar')` resolves to in server builds (`package.json`
 * `imports`): Node, and Workers, whose bundlers also match `browser`. The bar mounts only from
 * effects, which never run on the server, so this never runs either. Resolving the bar there would
 * bundle React's bar, Sanity UI and the whole Studio (`sanity`) into the server output.
 */
import type {mountPreviewBar as MountPreviewBar} from '../bar/PreviewBar'

export const mountPreviewBar: typeof MountPreviewBar = () => {
  throw new Error('sanity-plugin-visual-editor: the preview bar mounts in the browser only')
}
