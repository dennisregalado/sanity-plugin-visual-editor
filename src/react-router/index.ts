/**
 * React Router (v7, framework mode) adapter. React Router has no preview mode of its own, so this
 * is the framework-neutral `createWebVisualEditor` (preview as a signed cookie) plus the shapes of
 * React Router's loaders. The components live in `sanity-plugin-visual-editor/react-router/client`.
 *
 * In the server entry (a Worker's `workers/app.ts`), ahead of React Router:
 *
 * ```ts
 * const handled = await visualEditor.handle(request) // every Visual Editor route, 101s included
 * if (handled) return handled
 * return visualEditor.finalize(request, await requestHandler(request, context))
 * ```
 *
 * and in loaders, `await visualEditor.preview(args)` for the request's preview state.
 */
import type {PreviewBarBrand, PreviewBarData} from '../core/data'
import {
  createWebVisualEditor,
  type PreviewHub,
  type WebPreviewState,
  type WebVisualEditorOptions,
} from '../server'

export type ReactRouterVisualEditorOptions = WebVisualEditorOptions

/**
 * The bar's data as its loader returns it: plain JSON. `brand.icon` (a React node) is the Studio's
 * own and never set on the server, so it is left out, and the loader data types cleanly.
 */
export type ReactRouterPreviewBarData = Omit<PreviewBarData, 'brand'> & {
  brand: Omit<PreviewBarBrand, 'icon'>
}

/** A loader's (or action's) arguments, or the request itself. */
export type RequestLike = Request | {request: Request}

// Loader arguments have no `url`; a `Request` from any realm does.
const requestOf = (from: RequestLike): Request =>
  typeof (from as Request).url === 'string'
    ? (from as Request)
    : (from as {request: Request}).request

export function createReactRouterVisualEditor(options: ReactRouterVisualEditorOptions) {
  const editor = createWebVisualEditor(options)
  return {
    ...editor,
    /**
     * The request's preview state: `{ enabled, perspective, editor, linkSession }`. Takes a
     * loader's arguments or a `Request`. The root loader hands `enabled` to `<VisualEditor>`.
     */
    preview: (from: RequestLike): Promise<WebPreviewState> => editor.preview(requestOf(from)),
    /**
     * For reads in preview: the request's hub, or `null` (read Sanity as usual). See
     * `createWebVisualEditor`'s `hub`.
     */
    hub: (from: RequestLike): Promise<PreviewHub | null> => editor.hub(requestOf(from)),
    /**
     * The bar route's loader (`app/routes/__visual-editor.tsx`):
     * `export const loader = visualEditor.loadBar`. Throws a 404 outside preview, for the route's
     * error boundary. Render `<PreviewBarFrame data={loaderData} />`.
     */
    async loadBar(from: RequestLike): Promise<ReactRouterPreviewBarData> {
      const data = await editor.loadBar(requestOf(from))
      if (!data) {
        // React Router renders the nearest error boundary for a thrown `Response`.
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
