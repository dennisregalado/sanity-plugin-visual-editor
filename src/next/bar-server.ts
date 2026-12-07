/**
 * What `next/client`'s `import('#next-bar')` resolves to outside the browser (`package.json`
 * `imports`): Next's server build, and so the site's Worker. The bar mounts only from effects,
 * which never run on the server, so these never run either. Resolving the bar there would bundle
 * React's bar, Sanity UI and the whole Studio (`sanity`, behind the Studio layer's own dynamic
 * import) into the server output: about 13 MiB that no server code reaches.
 */
import type {mountPreviewBar as MountPreviewBar} from '../bar/PreviewBar'
import type {mountPreviewLinkError as MountPreviewLinkError} from '../bar/PreviewLinkError'

function browserOnly(): never {
  throw new Error('sanity-plugin-visual-editor: the preview bar mounts in the browser only')
}

export const mountPreviewBar: typeof MountPreviewBar = browserOnly
export const mountPreviewLinkError: typeof MountPreviewLinkError = browserOnly
