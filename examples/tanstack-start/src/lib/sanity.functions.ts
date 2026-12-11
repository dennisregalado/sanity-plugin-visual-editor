// Server functions: their bodies run on the server only, so they may read the request and use
// `visual-editor.server.ts`. Loaders call them on the server and, after navigation, from the browser.
import {notFound} from '@tanstack/react-router'
import {createServerFn} from '@tanstack/react-start'
import {getRequest} from '@tanstack/react-start/server'

import {fetchSanity, visualEditor} from './visual-editor.server'

/** The root layout's `preview`: whether this request is in preview mode. */
export const getPreview = createServerFn().handler(async () => {
  const {previewEnabled} = await visualEditor.preview(getRequest())
  return {preview: previewEnabled}
})

/** The bar page's data (it carries the server config), or a 404 outside preview. */
export const getPreviewBar = createServerFn().handler(async () => {
  const data = await visualEditor.loadBar(getRequest())
  if (!data) throw notFound()
  return data
})

export type Homepage = {
  _id: string
  _type: 'homepage'
  heading?: string
  sections?: {_key: string; title?: string}[]
}

export const getHomepage = createServerFn().handler(() =>
  fetchSanity<Homepage | null>(
    getRequest(),
    `*[_type == "homepage"][0]{_id, _type, heading, sections[]{_key, title}}`,
  ),
)

export type Page = {_id: string; _type: 'page'; title?: string}

export const getPage = createServerFn()
  .validator((slug: string) => slug)
  .handler(async ({data: slug}) => {
    const result = await fetchSanity<Page | null>(
      getRequest(),
      `*[_type == "page" && slug.current == $slug][0]{_id, _type, title}`,
      {slug},
    )
    if (!result.data) throw notFound()
    return {pageDoc: result.data, preview: result.preview}
  })
