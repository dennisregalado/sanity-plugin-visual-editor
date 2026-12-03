/**
 * The bar's server side, framework-neutral. See `preview-bar.ts` (handlers), `handler.ts` (the
 * whole surface as one `Request → Response` function) and `preview-hub.ts` (the realtime hub).
 */
export * from './preview-bar'

export {memoryStore} from '../core/preview-links'
export {
  LINK_SESSION_COOKIE,
  PREVIEW_SESSION_COOKIE,
  signLinkSession,
  signPreviewSession,
  verifyLinkSession,
  verifyPreviewSession,
} from './link-session'
export {
  createVisualEditorHandler,
  PREVIEW_SESSION_TTL_S,
  readCookies,
  type VisualEditorHandler,
  type VisualEditorHandlerOptions,
  type VisualEditorPreview,
} from './handler'
export type {PreviewLinkStore} from '../core/preview-links'
export type {SearchConfig, SearchDocumentType, SearchRoute} from '../core/link-search'
export type {PreviewBarBrand, PreviewBarData} from '../core/data'
export * from './preview-hub'
export type {HubConnectInfo} from '../core/hub-auth'
export * from './preview-routes'
export * from './link-error-html'
