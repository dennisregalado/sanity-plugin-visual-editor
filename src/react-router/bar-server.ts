/**
 * What `react-router/client`'s `import('#react-router-bar')` resolves to outside the browser
 * (`package.json` `imports`): React Router's server build, and so the site's Worker. The bar
 * mounts only from an effect, which never runs on the server, so this never runs either.
 * Resolving the bar there would bundle React's bar, Sanity UI and the whole Studio (`sanity`,
 * behind the Studio layer's own dynamic import) into the server output.
 *
 * Its own import (not Next's `#next-bar`) because Cloudflare's Vite plugin resolves the Worker
 * build with the `browser` condition too: this one names `workerd`, `worker` and `node` first.
 */
import type {mountPreviewBar as MountPreviewBar} from '../bar/PreviewBar'

export const mountPreviewBar: typeof MountPreviewBar = () => {
  throw new Error('sanity-plugin-visual-editor: the preview bar mounts in the browser only')
}
