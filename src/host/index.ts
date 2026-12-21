/**
 * The site side of the bar, with no React or Sanity UI: a same-origin iframe framing the bar's
 * route, mounted only in preview mode. Framework adapters call `mountPreviewBarHost` with their own
 * `refresh` (rerun the page's data in place) and `navigate` (client-side navigation).
 *
 * Same layout as Shopify's theme preview bar: the frame is always a full viewport tall and pinned to
 * the bar's edge (bottom by default, or top) of a bar-height wrapper that clips it. Opening a menu only stops the clipping, so the
 * frame's viewport never changes and its popovers position once, with no relayout. The wrapper is a
 * manual popover, so it sits in the top layer above every stacking context.
 *
 * The site bar has no document pane: that's the Visual Editor tool's alone.
 *
 * Click-to-edit (`overlay.ts`) runs only in the Visual Editor tool's frame (`mountPreviewBarFrame`),
 * not on the site.
 */
import {
  isInspectorShortcut,
  isPreviewBarFrame,
  isPreviewBarMessage,
  PREVIEW_BAR_HEIGHT,
  PREVIEW_BAR_ROUTE,
  PREVIEW_BAR_POSITION_PARAM,
  STUDIO_PREVIEW_PARAM,
  type PreviewBarMessage,
  type PreviewBarPosition,
} from '../core/protocol'
import type {SanityNode} from '../core/sanity-node'
import {mountClickToEdit} from './overlay'
import {coalesceRefresh} from './refresh'
import {
  createHiddenSignal,
  subscribePreviewEvents,
  type PreviewChange,
  type PreviewLiveStatus,
  type SubscribePreviewEventsOptions,
} from './preview-events'

export type PreviewBarHostOptions = {
  /** The bar's route. Default `/__visual-editor`. */
  basePath?: string
  /**
   * Reruns the page's data in place, no reload: SvelteKit `refreshAll`, React Router
   * `revalidator.revalidate()`, TanStack Router `router.invalidate({sync: true})`. Return a promise
   * that settles once the new data is on the page: refreshes run one at a time (see
   * {@link PreviewBarHost.refresh}), so one that settles early lets the next start too soon.
   */
  refresh: () => unknown
  /** Client-side navigation to a root-relative href (SvelteKit `goto`, Next.js `router.push`). */
  navigate: (href: string) => unknown
  /** The current path and query. Default `location.pathname + location.search`. */
  path?: string
  /**
   * Which edge the bar sits on. Default `'bottom'`, which never covers the site's own header.
   * With `'top'` the page gets `padding-top`; fixed or sticky headers at `top: 0` don't move and
   * sit under the bar.
   */
  position?: PreviewBarPosition
}

export type PreviewBarHost = {
  /**
   * Rerun the page's data (the `refresh` option), one refresh at a time: called while one runs,
   * it waits, and one more refresh then runs for every call made meanwhile. Resolves once a
   * refresh that started after the call has settled. Live changes and the bar use it.
   */
  refresh(): Promise<void>
  /** Tell the bar the page changed (call after every client-side navigation). */
  setPath(path: string): void
  /** Tell the bar how the storefront is following the preview hub (toasts). */
  setLiveStatus(status: PreviewLiveStatus): void
  destroy(): void
}

/**
 * Whether this window should show the bar: the top window only. The Studio's Visual Editor frames
 * the site with its own bar, and other embeds (thumbnails) shouldn't get one.
 */
export function isTopWindow() {
  return typeof window !== 'undefined' && window.self === window.top
}

function editMessage(node: SanityNode): PreviewBarMessage {
  return {type: 'sanity-visual-editor:edit', id: node.id, documentType: node.type, path: node.path}
}

function currentPath() {
  return window.location.pathname + window.location.search
}

/** The bar's height including the safe area on its edge, as a CSS length. */
function barHeight(position: PreviewBarPosition) {
  return `(${PREVIEW_BAR_HEIGHT}px + env(safe-area-inset-${position}, 0px))`
}

export function mountPreviewBarHost(options: PreviewBarHostOptions): PreviewBarHost {
  const basePath = options.basePath ?? PREVIEW_BAR_ROUTE
  const position: PreviewBarPosition = options.position === 'top' ? 'top' : 'bottom'
  const BAR_HEIGHT = barHeight(position)
  let path = options.path ?? currentPath()
  let destroyed = false
  const refresh = coalesceRefresh(() => options.refresh())
  /** Last hub transport status, resent when the bar signals `ready`. */
  let liveStatus: PreviewLiveStatus | null = null
  /** An overlay (menu, tooltip, dialog) is open: the whole frame shows and takes clicks. */
  let overlayOpen = false

  const wrapper = document.createElement('div')
  wrapper.setAttribute('popover', 'manual')
  wrapper.dataset.sanityPreviewBar = ''
  // Overrides the UA popover box (centred, bordered, padded, opaque). `z-index` only matters in
  // browsers without the Popover API, where the wrapper is not in the top layer.
  Object.assign(wrapper.style, {
    position: 'fixed',
    inset: position === 'top' ? '0 0 auto 0' : 'auto 0 0 0',
    zIndex: '2147483000',
    boxSizing: 'border-box',
    width: '100%',
    height: `calc${BAR_HEIGHT}`,
    margin: '0',
    padding: '0',
    border: '0',
    overflow: 'hidden',
    background: 'transparent',
  } satisfies Partial<CSSStyleDeclaration>)

  const iframe = document.createElement('iframe')
  iframe.src = position === 'top' ? `${basePath}?${PREVIEW_BAR_POSITION_PARAM}=top` : basePath
  iframe.title = 'Sanity preview bar'
  iframe.allow = 'clipboard-write'
  iframe.setAttribute(
    'sandbox',
    'allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation',
  )
  Object.assign(iframe.style, {
    position: 'absolute',
    [position]: `env(safe-area-inset-${position}, 0px)`,
    left: '0',
    display: 'block',
    width: '100%',
    height: '100dvh',
    border: '0',
    colorScheme: 'normal',
  } satisfies Partial<CSSStyleDeclaration>)

  wrapper.appendChild(iframe)
  document.body.appendChild(wrapper)
  if ('showPopover' in wrapper) wrapper.showPopover()

  // Reserve room so the bar never covers the footer (or, at the top, the start of the page).
  const root = document.documentElement
  root.style.setProperty(`padding-${position}`, `${PREVIEW_BAR_HEIGHT}px`)

  /**
   * Clipping for the current overlay state. The wrapper only clips; it must never scroll. A focus
   * inside the frame below the bar (Sanity UI focuses a menu's selected item before the bar reports
   * the menu open) scrolled it, and once the menu closed a top bar was scrolled out of its own strip.
   * The offset outlives `overflow: visible`, so it is reset whenever the wrapper clips again.
   */
  function layout() {
    wrapper.style.overflow = overlayOpen ? 'visible' : 'hidden'
    if (!overlayOpen) unscroll()
  }

  function unscroll() {
    if (wrapper.scrollTop || wrapper.scrollLeft) wrapper.scrollTo(0, 0)
  }
  wrapper.addEventListener('scroll', unscroll)

  function post(message: PreviewBarMessage) {
    iframe.contentWindow?.postMessage(message, window.location.origin)
  }

  function hide() {
    destroy()
  }

  function onMessage(event: MessageEvent) {
    if (event.origin !== window.location.origin || event.source !== iframe.contentWindow) return
    if (!isPreviewBarMessage(event.data)) return
    switch (event.data.type) {
      case 'sanity-visual-editor:ready':
        post({type: 'sanity-visual-editor:path', path})
        if (liveStatus) post({type: 'sanity-visual-editor:live-status', status: liveStatus})
        break
      case 'sanity-visual-editor:hide':
        hide()
        break
      // While a menu, tooltip or dialog is open the transparent frame stops being clipped so it
      // can draw above the bar; a click outside lands in the frame and closes it.
      case 'sanity-visual-editor:menu':
        overlayOpen = event.data.open
        layout()
        break
      case 'sanity-visual-editor:navigate':
        void options.navigate(event.data.href)
        break
      // `refreshed` once the page shows data read after this request (the bar's perspective
      // switch waits for it).
      case 'sanity-visual-editor:refresh':
        void refresh().then(() => post({type: 'sanity-visual-editor:refreshed'}))
        break
    }
  }

  // ⌘K / Ctrl+K on the page opens the bar's search, like the Studio's shortcut.
  function onKeyDown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      post({type: 'sanity-visual-editor:search'})
    }
  }

  window.addEventListener('message', onMessage)
  window.addEventListener('keydown', onKeyDown)

  function destroy() {
    if (destroyed) return
    destroyed = true
    window.removeEventListener('message', onMessage)
    window.removeEventListener('keydown', onKeyDown)
    root.style.removeProperty(`padding-${position}`)
    wrapper.remove()
  }

  return {
    refresh,
    setPath(next) {
      path = next
      // Before the bar's `ready` this posts into an empty frame and is dropped; `ready` resends it.
      post({type: 'sanity-visual-editor:path', path})
    },
    setLiveStatus(status) {
      liveStatus = status
      post({type: 'sanity-visual-editor:live-status', status})
    },
    destroy,
  }
}

export type PreviewBarFrameOptions = {
  /** Reruns the page's data in place, no reload; see {@link PreviewBarHostOptions.refresh}. */
  refresh: () => unknown
  /** Client-side navigation to a root-relative href (SvelteKit `goto`, Next.js `router.push`). */
  navigate: (href: string) => unknown
  /** The current path and query. Default `location.pathname + location.search`. */
  path?: string
  /**
   * The Visual Editor tool was hidden (`false`) or shown again (`true`): with Sanity's
   * `reactActivityMode`, the Studio keeps it mounted behind the editor's other tools, and this page
   * keeps running. `connectVisualEditor` lets the live connection go while hidden.
   */
  onVisibilityChange?: (visible: boolean) => void
  /**
   * Click-to-edit while the bar's inspector is on (its button or ⌘⇧I): hovering an element with
   * `data-sanity` outlines it, and clicking it opens that document and field in the tool's pane.
   * Default `true`; `false` leaves it out, and the inspector does nothing.
   */
  clickToEdit?: boolean
}

/**
 * The site's side when the Studio's Visual Editor tool frames it (`isPreviewBarFrame()`): no bar
 * here (the tool shows it above the frame), just the tool's messages. The page reports its path
 * on load and after every navigation (`setPath`), reruns its data when the bar switches
 * perspective, and navigates when a search result is picked. Only the parent window on this
 * origin is listened to. Click-to-edit follows the bar's inspector; ⌘⇧I on the page toggles it.
 */
export function mountPreviewBarFrame(options: PreviewBarFrameOptions): PreviewBarHost {
  let path = options.path ?? currentPath()
  let destroyed = false
  const refresh = coalesceRefresh(() => options.refresh())

  function post(message: PreviewBarMessage) {
    window.parent.postMessage(message, window.location.origin)
  }

  function onMessage(event: MessageEvent) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return
    if (!isPreviewBarMessage(event.data)) return
    switch (event.data.type) {
      case 'sanity-visual-editor:ready':
        post({type: 'sanity-visual-editor:frame-path', path})
        break
      case 'sanity-visual-editor:navigate':
        void options.navigate(event.data.href)
        break
      case 'sanity-visual-editor:refresh':
        void refresh().then(() => {
          if (!destroyed) post({type: 'sanity-visual-editor:refreshed'})
        })
        break
      case 'sanity-visual-editor:inspector':
        clickToEdit?.setActive(event.data.active)
        if (event.data.active && event.data.flash) clickToEdit?.flash()
        break
      case 'sanity-visual-editor:labels':
        clickToEdit?.setLabels(event.data.labels)
        break
      case 'sanity-visual-editor:focus':
        clickToEdit?.setFocus(event.data)
        break
      case 'sanity-visual-editor:visibility':
        options.onVisibilityChange?.(event.data.visible)
        break
    }
  }

  // ⌘⇧I / Ctrl+Shift+I on the page toggles the bar's inspector, as it does in the bar.
  function onKeyDown(event: KeyboardEvent) {
    if (!isInspectorShortcut(event)) return
    event.preventDefault()
    post({type: 'sanity-visual-editor:toggle-inspector'})
  }

  // Off until the tool says the inspector is on (it does after every page load).
  const clickToEdit =
    options.clickToEdit === false
      ? null
      : mountClickToEdit({
          active: false,
          onEdit: (node) => post(editMessage(node)),
          onDescribe: (nodes) => post({type: 'sanity-visual-editor:describe', nodes}),
        })

  window.addEventListener('message', onMessage)
  if (clickToEdit) window.addEventListener('keydown', onKeyDown)
  post({type: 'sanity-visual-editor:frame-path', path})

  return {
    refresh,
    setPath(next) {
      path = next
      if (!destroyed) post({type: 'sanity-visual-editor:frame-path', path})
    },
    setLiveStatus(status) {
      if (!destroyed) post({type: 'sanity-visual-editor:live-status', status})
    },
    destroy() {
      destroyed = true
      window.removeEventListener('message', onMessage)
      window.removeEventListener('keydown', onKeyDown)
      clickToEdit?.destroy()
    },
  }
}

export type ConnectVisualEditorOptions = PreviewBarHostOptions &
  SubscribePreviewEventsOptions & {
    /** Whether preview mode is active on the current page. */
    enabled: boolean
    /** Set `false` to skip subscribing to realtime preview hub events. Default `true`. */
    live?: boolean
    /**
     * Called with each batch of realtime hub changes in place of a refresh. Default: the host's
     * {@link PreviewBarHost.refresh}, one at a time. A handler that refreshes should call the
     * `refresh` it is given (that one) rather than the router directly, to keep it so.
     */
    onLiveChange?: (change: PreviewChange, refresh: () => Promise<void>) => void
  }

/**
 * One-call storefront entry point: automatically skips non-preview pages, `?studio-preview`
 * thumbnails, and third-party iframes; mounts `mountPreviewBarFrame` inside the Studio Visual
 * Editor or `mountPreviewBarHost` in the top window; and subscribes to realtime preview events.
 */
export function connectVisualEditor(options: ConnectVisualEditorOptions): PreviewBarHost {
  const {
    enabled,
    live = true,
    onLiveChange,
    socketPath,
    eventsPath,
    onStatus,
    pauseWhenHidden,
    hidden,
    ...hostOptions
  } = options
  const frame = isPreviewBarFrame()
  const studioPreview =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).has(STUDIO_PREVIEW_PARAM)
  if (!enabled || studioPreview || (!isTopWindow() && !frame)) {
    return {refresh: async () => {}, setPath() {}, setLiveStatus() {}, destroy() {}}
  }
  // In the Visual Editor tool's frame, the tool says when the Studio hides it (another tool is
  // open): the page can't tell, its `visibilityState` stays `visible`.
  const frameHidden = createHiddenSignal()
  const host = frame
    ? mountPreviewBarFrame({
        ...hostOptions,
        onVisibilityChange: (visible) => frameHidden.set(!visible),
      })
    : mountPreviewBarHost(hostOptions)
  const stopLive =
    live !== false
      ? subscribePreviewEvents(
          (change) => {
            if (onLiveChange) onLiveChange(change, host.refresh)
            else void host.refresh()
          },
          {
            socketPath,
            eventsPath,
            pauseWhenHidden,
            hidden: {
              hidden: () => frameHidden.hidden() || hidden?.hidden() === true,
              subscribe(listener) {
                const stopFrame = frameHidden.subscribe(listener)
                const stop = hidden?.subscribe(listener)
                return () => {
                  stopFrame()
                  stop?.()
                }
              },
            },
            onStatus(status) {
              host.setLiveStatus(status)
              onStatus?.(status)
            },
          },
        )
      : undefined
  return {
    refresh: () => host.refresh(),
    setPath(next) {
      host.setPath(next)
    },
    setLiveStatus(status) {
      host.setLiveStatus(status)
    },
    destroy() {
      stopLive?.()
      host.destroy()
    },
  }
}

export {isPreviewBarFrame, STUDIO_PREVIEW_PARAM} from '../core/protocol'
export {coalesceRefresh, REFRESH_TIMEOUT_MS, type CoalesceRefreshOptions} from './refresh'
export {
  findSanityTarget,
  mountClickToEdit,
  type ClickToEdit,
  type ClickToEditOptions,
  type SanityTarget,
} from './overlay'
export {
  createHiddenSignal,
  HIDDEN_PAUSE_MS,
  PREVIEW_EVENTS_PATH,
  PREVIEW_SOCKET_PATH,
  subscribePreviewEvents,
  type PreviewChange,
  type PreviewHiddenSignal,
  type PreviewLiveStatus,
  type SubscribePreviewEventsOptions,
} from './preview-events'
