/**
 * React Router (v7+) adapter, which is also the Hydrogen adapter: Hydrogen apps are React Router
 * apps. Server side only; the components live in `sanity-plugin-visual-editor/react-router/client`.
 *
 * In the server entry (Hydrogen's `server.ts`), before React Router's handler:
 *
 * ```ts
 * const visualEditor = createReactRouterVisualEditor({...})
 * const handled = await visualEditor.handle(request)
 * if (handled) return handled
 * const preview = await visualEditor.preview(request)
 * // …pass `preview` to the load context, then:
 * return visualEditor.finalize(preview, await handleRequest(request))
 * ```
 *
 * Off Cloudflare (Oxygen, Vercel, Netlify), give it `hub: () => remotePreviewHub({url, secret})`.
 */
import type {PreviewBarData} from '../core/data'
import {createVisualEditorHandler, type VisualEditorHandlerOptions} from '../server/handler'

export type ReactRouterVisualEditorOptions = VisualEditorHandlerOptions

export function createReactRouterVisualEditor(options: ReactRouterVisualEditorOptions) {
  const handler = createVisualEditorHandler(options)
  return {
    ...handler,
    /**
     * The bar route's loader (`/__visual-editor`): its data, or a thrown 404 outside preview.
     * Render `<PreviewBarFrame data={loaderData} />`.
     */
    async loadBar(request: Request): Promise<PreviewBarData> {
      const data = await handler.loadBar(request)
      if (!data) {
        // React Router renders the nearest error boundary for a thrown Response.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw new Response('Not found', {
          status: 404,
          headers: {'cache-control': 'private, no-store', 'x-robots-tag': 'noindex'},
        })
      }
      return data
    },
  }
}

export type ReactRouterVisualEditor = ReturnType<typeof createReactRouterVisualEditor>

export {remotePreviewHub, kvStore, memoryStore} from '../server'
export type {
  KVNamespaceLike,
  PreviewHubFetcher,
  PreviewLinkStore,
  RemotePreviewHubOptions,
  VisualEditorPreview,
} from '../server'
