import type {PreviewBarBrand} from '../core/data'
import {PREVIEW_LINK_TTL_SECONDS} from '../core/preview-links'

export type PreviewLinkErrorRenderContext = {
  status: 404 | 503
  expired: boolean
  brand: PreviewBarBrand
  studioPath: string
  request: Request
}

export type PreviewLinkErrorRenderer = (
  context: PreviewLinkErrorRenderContext,
) => Response | string | Promise<Response | string>

const TTL_DAYS = PREVIEW_LINK_TTL_SECONDS / (24 * 60 * 60)

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Default zero-JS HTML screen for expired or unavailable `/p/<code>` preview links.
 * Matches Sanity Presentation's `ErrorCard` (`sanity@7.1`): a flat full-height `@sanity/ui@4`
 * card centring a 320px `Container` with 20px padding, a gap-20 stack of the semibold title and
 * muted message (gap 12) over a ghost "Open Studio" button. The title and message are `@sanity/ui@5`
 * `Text size={1} trim`: 13px type on 19.5px lines, each block trimmed by 5px top and bottom. Override via `renderLinkError` to customize.
 */
export function renderPreviewLinkErrorHtml({
  expired,
  brand,
  studioPath = '/studio',
}: Pick<PreviewLinkErrorRenderContext, 'expired' | 'brand'> & {studioPath?: string}): string {
  const title = expired ? 'This preview link has expired' : 'This preview link couldn’t be opened'
  const message = expired
    ? `Preview links open for ${TTL_DAYS} days. Ask the person who shared it for a new link.`
    : 'Something went wrong on our side. Try the link again in a moment.'
  const pageTitle = expired ? 'Preview link expired' : 'Preview link error'
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${escapeHtml(pageTitle)} · ${escapeHtml(brand.title)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --fg: #252837;
    --muted: #515870;
    --btn-bg: #f6f6f8;
    --btn-fg: #4e556d;
    --btn-border: #e6e6ea;
    --btn-hover-bg: #eeeef1;
    --btn-hover-fg: #353a4d;
    --btn-hover-border: #dedee4;
    --btn-active-bg: #e3e4e8;
    --btn-active-fg: #222533;
    --btn-active-border: #d4d5db;
    --focus-ring: #556bfc;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #13141b;
      --fg: #e3e4e8;
      --muted: #9499ad;
      --btn-bg: #191a24;
      --btn-fg: #999eb3;
      --btn-border: #262837;
      --btn-hover-bg: #21232f;
      --btn-hover-fg: #c1c3d0;
      --btn-hover-border: #2e3141;
      --btn-active-bg: #2a2d3f;
      --btn-active-fg: #e6e7ec;
      --btn-active-border: #363a50;
      --focus-ring: #596ffc;
    }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    background: var(--bg);
    color: var(--fg);
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Liberation Sans", Helvetica, Arial, system-ui, sans-serif;
    font-size: 13px;
    line-height: 19px;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  main {
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .container {
    width: 100%;
    max-width: 320px;
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .copy {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  h1 {
    margin: 0;
    font-size: 13px;
    line-height: 19.5px;
    font-weight: 600;
    color: var(--fg);
  }
  p {
    margin: 0;
    font-size: 13px;
    line-height: 19.5px;
    font-weight: 400;
    color: var(--muted);
  }
  /* \`Text trim\`: the line box's half-leading and ascender above the cap height go. */
  h1::before, h1::after, p::before, p::after { content: ""; display: block; width: 0; height: 0; }
  h1::before, p::before { margin-bottom: -5px; }
  h1::after, p::after { margin-top: -5px; }
  .actions { display: flex; }
  a.button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 3px;
    font-size: 13px;
    line-height: 19px;
    font-weight: 500;
    text-decoration: none;
    background: var(--btn-bg);
    color: var(--btn-fg);
    box-shadow: inset 0 0 0 1px var(--btn-border);
    transition: background-color 100ms, color 100ms, box-shadow 100ms;
  }
  a.button:hover {
    background: var(--btn-hover-bg);
    color: var(--btn-hover-fg);
    box-shadow: inset 0 0 0 1px var(--btn-hover-border);
  }
  a.button:active {
    background: var(--btn-active-bg);
    color: var(--btn-active-fg);
    box-shadow: inset 0 0 0 1px var(--btn-active-border);
  }
  a.button:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1px var(--btn-border), 0 0 0 1px var(--bg), 0 0 0 3px var(--focus-ring);
  }
</style>
</head>
<body>
  <main>
    <div class="container">
      <div class="copy">
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(message)}</p>
      </div>
      <div class="actions">
        <a class="button" href="${escapeHtml(studioPath)}">Open Studio</a>
      </div>
    </div>
  </main>
</body>
</html>`
}
