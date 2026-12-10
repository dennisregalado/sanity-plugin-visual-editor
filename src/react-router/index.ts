/**
 * React Router (v7, framework mode) adapter. React Router has no preview mode of its own, so this
 * is the framework-neutral `createVisualEditorHandler` (preview as signed cookies) in the shapes of
 * React Router's loaders. The components live in `sanity-plugin-visual-editor/react-router/client`.
 *
 * In the server entry (a Worker's `workers/app.ts`), ahead of React Router:
 *
 * ```ts
 * const handled = await visualEditor.fetch(request) // every Visual Editor route, 101s included
 * if (handled) return handled
 * return visualEditor.finalize(request, await requestHandler(request, context))
 * ```
 *
 * and in loaders, `await visualEditor.preview(args)` for the client and hub to read with.
 */
import {
  createVisualEditorHandler,
  type SerializedPreviewBarData,
  type VisualEditorHandlerOptions,
  type VisualEditorPreview,
} from '../server'

export type ReactRouterVisualEditorOptions = VisualEditorHandlerOptions

/** A loader's (or action's) arguments, or the request itself. */
export type RequestLike = Request | {request: Request}

// Loader arguments have no `url`; a `Request` from any realm does.
const requestOf = (from: RequestLike): Request =>
  typeof (from as Request).url === 'string'
    ? (from as Request)
    : (from as {request: Request}).request

export function createReactRouterVisualEditor(options: ReactRouterVisualEditorOptions) {
  const handler = createVisualEditorHandler(options)
  return {
    ...handler,
    /**
     * For loaders: `{ previewEnabled, perspective, client, hub }` for this request. Takes a
     * loader's arguments or a `Request`. The root loader hands `previewEnabled` to `<VisualEditor>`.
     */
    preview: (from: RequestLike): Promise<VisualEditorPreview> => handler.preview(requestOf(from)),
    /**
     * The bar route's loader (`app/routes/visual-editor.tsx`):
     * `export const loader = visualEditor.loadBar`. Throws a 404 outside preview, for the route's
     * error boundary. Render `<PreviewBarFrame data={loaderData} />`.
     */
    async loadBar(from: RequestLike): Promise<SerializedPreviewBarData> {
      const data = await handler.loadBar(requestOf(from))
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
