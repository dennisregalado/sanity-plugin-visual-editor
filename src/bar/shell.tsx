import '@sanity/ui/styles.css'
import AddIcon from '@sanity/icons/Add'
import SearchIcon from '@sanity/icons/Search'
import {Flex, ThemeProvider, usePrefersDark} from '@sanity/ui'
import {Button} from '@sanity/ui'
import {buildTheme} from '@sanity/ui/theme'
import {ToastProvider, useToast} from '@sanity/ui/toast'
import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {createRefreshWaiter} from './refresh'
import type {PreviewBarData} from '../core/data'
import type {PreviewBarSelection} from '../core/protocol'
import {isPreviewBarMessage, type PaneSide, type PreviewBarMessage} from '../core/protocol'
import {BarDataContext, BarPositionContext, useBarData} from './context'
import {Logo} from './logo'
import {StudioTooltip} from './StudioTooltip'
import {WorkspaceMenu} from './WorkspaceMenu'
import type {StudioConfigLoader} from './StudioLayer'

export type {StudioConfigLoader}

/**
 * The bar's client-side options, for `mountPreviewBar` (and Next.js's `PreviewBarFrame`). Not the
 * server config of the same old name (`createPreviewBar` in `sanity-plugin-visual-editor/server`).
 */
export type PreviewBarClientOptions = {
  studioConfig?: StudioConfigLoader
  documentPane?: boolean | DocumentPaneOptions
  /**
   * The Edit button opens the Studio's Visual Editor tool: by default the one the server config
   * names (`visualEditorTool` in `createPreviewBar`, default `visual-editor`). Set this only to
   * override it here: `{tool}` for another tool, `false` for no link, `true` for the link even with
   * `documentPane`. With `documentPane` (and `studioConfig`), Edit opens the pane unless this is set.
   */
  visualEditor?: boolean | {tool?: string}
  menu?: {code?: string; editPreferences?: () => void}
}

/** The Visual Editor tool's "…" menu: "Edit code" opens `code`, "Edit preferences" opens `preferences`. */
export type MoreMenuOptions = {
  code?: string
  preferences?: {id: string; type: string}
}

/** `documentPane` settings. */
export type DocumentPaneOptions = {
  allFieldsGroup?: boolean
  side?: PaneSide
}

/** @deprecated Renamed `PreviewBarClientOptions`, apart from the server's `PreviewBarOptions`. */
export type PreviewBarOptions = PreviewBarClientOptions

export type {PreviewBarData}

export const theme = buildTheme()

/** Shared bar chrome: scrollbar, home link, spinner, pane resizer, search row. */
export const SHARED_BAR_CSS = `
.preview-bar-search-layer * { pointer-events: auto; }
.preview-bar-home { display: flex; border-radius: 3px; outline: none; text-decoration: none; }
.preview-bar-home:focus-visible { box-shadow: 0 0 0 1px var(--card-bg-color), 0 0 0 3px var(--card-focus-ring-color); }
.preview-bar-layout { display: flex; align-items: center; gap: 4px; }
.preview-bar-start { display: flex; align-items: center; gap: 4px; flex: none; }
.preview-bar-center { display: flex; align-items: center; flex: 1; min-width: 0; }
.preview-bar-end { display: flex; align-items: center; gap: 4px; flex: none; }
::-webkit-scrollbar { width: 12px; height: 12px; }
::-webkit-scrollbar-corner { background-color: transparent; }
::-webkit-scrollbar-thumb { background-clip: content-box; background-color: var(--card-border-color); border: 4px solid transparent; }
::-webkit-scrollbar-thumb:hover { background-color: var(--card-muted-fg-color); }
::-webkit-scrollbar-track { background: transparent; }
.preview-bar-pane-resizer { position: absolute; top: 0; bottom: 0; left: 0; width: 6px; cursor: ew-resize; touch-action: none; outline: none; z-index: 1000; }
.preview-bar-pane-resizer[data-side="left"] { left: auto; right: 0; }
.preview-bar-pane-resizer::after { content: ''; position: absolute; top: 0; bottom: 0; left: 0; width: 2px; background: transparent; transition: background-color 0.1s; }
.preview-bar-pane-resizer[data-side="left"]::after { left: auto; right: 0; }
.preview-bar-pane-resizer:hover::after, .preview-bar-pane-resizer[data-active]::after, .preview-bar-pane-resizer:focus-visible::after { background: var(--card-focus-ring-color, #556bfc); }
@keyframes preview-bar-spin { to { transform: rotate(360deg); } }
.preview-bar-spinner { animation: preview-bar-spin 0.6s linear infinite; }
`

export type BarHost = {
  post: (message: PreviewBarMessage) => void
  subscribe: (listener: (message: PreviewBarMessage) => void) => () => void
  initialPath: () => string | null
}

const frameHost: BarHost = {
  post: (message) => window.parent.postMessage(message, window.location.origin),
  subscribe(listener) {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== window.parent) return
      if (isPreviewBarMessage(event.data)) listener(event.data)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  },
  initialPath() {
    try {
      const {pathname, search} = window.parent.location
      return `${pathname}${search}`
    } catch {
      return null
    }
  },
}

let host: BarHost = frameHost

export function bindBarHost(h: BarHost) {
  host = h
}

export function getBarHost() {
  return host
}

export function postToHost(message: PreviewBarMessage) {
  host.post(message)
}

function readParentPath() {
  return host.initialPath()
}

export function useHostPath() {
  const [path, setPath] = useState<string | null>(readParentPath)

  useEffect(() => {
    function onMessage(message: PreviewBarMessage) {
      if (message.type === 'sanity-visual-editor:path') {
        setPath(message.path)
      }
    }
    const unsubscribe = host.subscribe(onMessage)
    postToHost({type: 'sanity-visual-editor:ready'})
    return () => unsubscribe()
  }, [])

  return path
}

const LIVE_STATUS_TOAST_ID = 'sanity-visual-editor:live-status'

export function useLiveStatusToasts() {
  const toast = useToast()
  const previous = useRef<'connected' | 'polling' | 'offline' | null>(null)

  useEffect(() => {
    return host.subscribe((message) => {
      if (message.type !== 'sanity-visual-editor:live-status') return
      const {status} = message
      const prior = previous.current
      previous.current = status
      if (status === 'offline') {
        toast.push({
          id: LIVE_STATUS_TOAST_ID,
          status: 'error',
          title: 'Live updates paused',
          description: "Can't reach the preview hub. Retrying…",
          closable: true,
          duration: 10_000,
        })
        return
      }
      // Polling still delivers live updates (and is all Vite dev has), so only an outage is news.
      if (prior === 'offline') {
        toast.push({
          id: LIVE_STATUS_TOAST_ID,
          status: 'success',
          title: 'Live updates restored',
          duration: 2_500,
        })
      }
    })
  }, [toast])
}

/**
 * Asks the host to rerun the storefront's queries and resolves once it reports `refreshed`, or
 * after `HOST_REFRESH_TIMEOUT_MS`: a page mid-load, a 404 or a page without the host never answers.
 */
export function useHostRefresh() {
  const waiter = useMemo(
    () => createRefreshWaiter(() => postToHost({type: 'sanity-visual-editor:refresh'})),
    [],
  )

  useEffect(() => {
    const unsubscribe = host.subscribe((message: PreviewBarMessage) => {
      if (message.type === 'sanity-visual-editor:refreshed') waiter.settle()
    })
    return () => {
      unsubscribe()
      waiter.settle()
    }
  }, [waiter])

  return waiter.request
}

const OVERFLOW_CLOSE_DELAY_MS = 250

export function useHostOverflow() {
  const open = useRef(new Set<string>())
  const hostOpen = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(closeTimer.current), [])
  return useCallback((key: string, visible: boolean) => {
    const overlays = open.current
    if (visible) overlays.add(key)
    else overlays.delete(key)
    clearTimeout(closeTimer.current)
    if (overlays.size > 0) {
      if (!hostOpen.current) {
        hostOpen.current = true
        postToHost({type: 'sanity-visual-editor:menu', open: true})
      }
    } else if (hostOpen.current) {
      closeTimer.current = setTimeout(() => {
        hostOpen.current = false
        postToHost({type: 'sanity-visual-editor:menu', open: false})
      }, OVERFLOW_CLOSE_DELAY_MS)
    }
  }, [])
}

export type SetOverflow = ReturnType<typeof useHostOverflow>

export function overflowWhileHovered(key: string, setOverflow: SetOverflow) {
  return {
    onMouseEnter: () => setOverflow(key, true),
    onMouseLeave: () => setOverflow(key, false),
    onFocus: () => setOverflow(key, true),
    onBlur: () => setOverflow(key, false),
  }
}

const OVERLAYS = '[data-ui="Dialog"], [data-ui="Popover"], [data-ui="Tooltip"]'

export function usePaneOverlays(
  open: boolean,
  width: number,
  side: PaneSide,
  setOverflow: SetOverflow,
) {
  useEffect(() => {
    if (!open) return
    let frame = 0
    function check() {
      frame = 0
      const outside = [...document.querySelectorAll<HTMLElement>(OVERLAYS)].some((element) => {
        if (element.closest('[data-preview-bar-panel]')) return false
        if (element.dataset.ui === 'Dialog') return true
        const rect = element.getBoundingClientRect()
        if (rect.width === 0) return false
        return side === 'right' ? rect.left < window.innerWidth - width - 1 : rect.right > width + 1
      })
      setOverflow('pane-overlay', outside)
    }
    const observer = new MutationObserver(() => {
      frame ||= requestAnimationFrame(check)
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'data-placement'],
    })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      setOverflow('pane-overlay', false)
    }
  }, [open, width, side, setOverflow])
}

function isEditable(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return Boolean(
    element?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'),
  )
}

export function usePaneShortcut(toggle: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'e' || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.repeat || event.isComposing || isEditable(event.target)) return
      event.preventDefault()
      toggle()
    }
    function onMessage(message: PreviewBarMessage) {
      if (message.type === 'sanity-visual-editor:pane') toggle()
    }
    window.addEventListener('keydown', onKeyDown)
    const unsubscribe = host.subscribe(onMessage)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      unsubscribe()
    }
  }, [toggle, enabled])
}

export function useSearchShortcut(open: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        open()
      }
    }
    function onMessage(message: PreviewBarMessage) {
      if (message.type === 'sanity-visual-editor:search') open()
    }
    window.addEventListener('keydown', onKeyDown)
    const unsubscribe = host.subscribe(onMessage)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      unsubscribe()
    }
  }, [open, enabled])
}

export function useElementWidth(element: HTMLElement | null) {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setWidth(Math.round(entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return width
}

export type ToolEditorState = {open: boolean; available?: boolean; toggle?: boolean}

export function useToolEditor(enabled: boolean, initial?: ToolEditorState) {
  const [state, setState] = useState<ToolEditorState>(initial ?? {open: false})
  useEffect(() => {
    if (!enabled) return
    function onMessage(message: PreviewBarMessage) {
      if (message.type === 'sanity-visual-editor:editor-state') {
        setState({open: message.open, available: message.available, toggle: message.toggle})
      }
    }
    const unsubscribe = host.subscribe(onMessage)
    return () => unsubscribe()
  }, [enabled])
  return state
}

export function sameSelection(a: PreviewBarSelection, b: PreviewBarSelection) {
  return (
    a.selected === b.selected && [...a.excluded].sort().join() === [...b.excluded].sort().join()
  )
}

/** The Visual Editor's inspector (click-to-edit) is on for this tab. */
export const INSPECTOR_KEY = 'sanity-visual-editor:inspector'

export function readInspector() {
  try {
    return window.sessionStorage.getItem(INSPECTOR_KEY) === '1'
  } catch {
    return false
  }
}

export function Brand({
  mode,
  showTitle,
  onSearch,
  showSearch = true,
  searchDisabled = false,
  newDocument,
  setOverflow,
}: {
  mode: 'site' | 'tool'
  showTitle: boolean
  onSearch: () => void
  /** Site search button. Hidden until the editor is signed in. */
  showSearch?: boolean
  /** The Studio's search is still loading. */
  searchDisabled?: boolean
  newDocument: {
    open: boolean
    onToggle: () => void
    ref: (element: HTMLElement | null) => void
  } | null
  setOverflow: SetOverflow
}) {
  const {brand, studioPath, search} = useBarData()
  const inTool = mode === 'tool'
  return (
    <Flex align="center" gap={1} flex="none">
      <a
        href={studioPath}
        target={inTool ? '_top' : '_blank'}
        rel={inTool ? undefined : 'noopener'}
        aria-label={inTool ? 'Back to Sanity Studio' : 'Open Sanity Studio'}
        className="preview-bar-home"
        onClick={(event) => {
          if (!inTool || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
            return
          event.preventDefault()
          postToHost({type: 'sanity-visual-editor:studio-home'})
        }}
      >
        <Flex
          align="center"
          justify="center"
          style={{width: 25, height: 25, borderRadius: 3, overflow: 'hidden'}}
        >
          {brand.icon ?? (brand.logo && <Logo logo={brand.logo} />)}
        </Flex>
      </a>
      {showTitle && (
        <WorkspaceMenu
          onOpenChange={(open) => setOverflow('workspace-menu', open)}
          onHoverChange={(hovered) => setOverflow('workspace-button', hovered)}
        />
      )}
      {newDocument && (
        <span
          style={{display: 'flex'}}
          {...overflowWhileHovered('new-document-button', setOverflow)}
        >
          <StudioTooltip content="Create new document" disabled={newDocument.open}>
            <Button
              ref={newDocument.ref}
              mode="bleed"
              padding={2}
              icon={AddIcon}
              selected={newDocument.open}
              aria-label="Create new document"
              aria-haspopup="true"
              aria-expanded={newDocument.open}
              onClick={newDocument.onToggle}
            />
          </StudioTooltip>
        </span>
      )}
      {search && mode === 'site' && showSearch && (
        <span style={{display: 'flex'}} {...overflowWhileHovered('search-button', setOverflow)}>
          <StudioTooltip content="Search" hotkeys={['Mod', 'K']}>
            <Button
              mode="bleed"
              padding={2}
              icon={SearchIcon}
              aria-label="Search"
              disabled={searchDisabled}
              onClick={onSearch}
            />
          </StudioTooltip>
        </span>
      )}
    </Flex>
  )
}

const STUDIO_SCHEME_KEY = 'sanityStudio:ui:colorScheme'

function readStudioScheme(): 'light' | 'dark' | 'system' {
  try {
    const value = window.localStorage.getItem(STUDIO_SCHEME_KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

export function useStudioScheme() {
  const prefersDark = usePrefersDark()
  const [setting, setSetting] = useState(readStudioScheme)
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === STUDIO_SCHEME_KEY || event.key === null) setSetting(readStudioScheme())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  return setting === 'system' ? (prefersDark ? 'dark' : 'light') : setting
}

export function BarProviders({
  data,
  position,
  css,
  children,
}: {
  data: PreviewBarData
  position: 'top' | 'bottom'
  css: string
  children: ReactNode
}) {
  const scheme = useStudioScheme()
  return (
    <ThemeProvider theme={theme} scheme={scheme}>
      <ToastProvider zOffset={4000}>
        <BarDataContext.Provider value={data}>
          <BarPositionContext.Provider value={position}>
            <style>{css}</style>
            {children}
          </BarPositionContext.Provider>
        </BarDataContext.Provider>
      </ToastProvider>
    </ThemeProvider>
  )
}
