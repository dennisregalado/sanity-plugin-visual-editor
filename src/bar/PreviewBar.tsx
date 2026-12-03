import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import type {PreviewBarData} from '../core/data'
import {readPreviewBarPosition} from '../core/protocol'
import {injectStudioDocumentCss, keepStyledComponentsLast} from './document-css'
import {SitePreviewBarApp} from './SitePreviewBar'
import {VisualEditorBarApp} from './VisualEditorBar'
import {
  bindBarHost,
  type BarHost,
  type DocumentPaneOptions,
  type PreviewBarClientOptions,
  type PreviewBarOptions,
  type StudioConfigLoader,
  type ToolEditorState,
} from './shell'

export type {StudioConfigLoader}
export type {PreviewBarData}
export type {PreviewBarClientOptions, PreviewBarOptions, DocumentPaneOptions, BarHost}

/**
 * The bar rendered natively inside a running Studio, for the Visual Editor tool
 * (`sanity-plugin-visual-editor/studio`): no frame, the Studio's own context (pass its `sanity` module), and
 * the tool as the host. Always at the top, in tool mode.
 */
export function PreviewBarView({
  data,
  host: toolHost,
  sanity,
  options = {},
  editorState,
  pageDocument,
}: {
  data: PreviewBarData
  host: BarHost
  sanity: unknown
  options?: PreviewBarClientOptions
  editorState?: ToolEditorState
  pageDocument?: {id: string; type: string} | null
}) {
  bindBarHost(toolHost)
  return (
    <VisualEditorBarApp
      data={data}
      options={options}
      native={sanity}
      editorState={editorState}
      pageDocument={pageDocument}
    />
  )
}

/** Renders the bar into `element` and returns its unmount function. */
export function mountPreviewBar(
  element: HTMLElement,
  data: PreviewBarData,
  options: PreviewBarClientOptions = {},
) {
  injectStudioDocumentCss(element.ownerDocument, {transparent: true})
  const stopReordering = keepStyledComponentsLast(element.ownerDocument)
  const root = createRoot(element)
  const position = readPreviewBarPosition(window.location.search)
  root.render(
    <StrictMode>
      <SitePreviewBarApp data={data} options={options} position={position} />
    </StrictMode>,
  )
  return () => {
    root.unmount()
    stopReordering()
  }
}

export {SitePreviewBar, SitePreviewBarApp} from './SitePreviewBar'
export {VisualEditorBar, VisualEditorBarApp} from './VisualEditorBar'
