import {index, layout, route, type RouteConfig} from '@react-router/dev/routes'

export default [
  // The bar's own page, outside the site's chrome.
  route('__visual-editor', 'routes/visual-editor.tsx'),
  layout('routes/site.tsx', [index('routes/home.tsx'), route('pages/:slug', 'routes/page.tsx')]),
] satisfies RouteConfig
