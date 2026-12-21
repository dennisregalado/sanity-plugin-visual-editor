---
'sanity-plugin-visual-editor': minor
---

Shopify-style market picker and language label in the preview bar, for sites in several languages: `localization` in `createPreviewBar` (and every adapter's options) takes the object `marketsLocalization(config)` from `sanity-plugin-markets/core` returns. The picker is a pill like the perspective switcher, with each market's flag emoji and country code (`country`, or else read from a flag `icon`), and beside it, as plain muted text, is the page's language. It sits beside the page picker in the Visual Editor tool and beside the perspective on the site, and opens the current page in the market's language: the translation's own URL when `group`, `pageDocuments` and `search.types` can find it (`/about` → `/fr/a-propos`), else the same path under the language's prefix. New `<basePath>/language` route (`previewBar.language` on SvelteKit), and `languages` in `PreviewBarData`. Without `localization` the bar is unchanged.
