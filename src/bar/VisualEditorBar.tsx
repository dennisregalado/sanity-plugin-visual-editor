import AddIcon from '@sanity/icons/Add'
import CodeIcon from '@sanity/icons/Code'
import CogIcon from '@sanity/icons/Cog'
import EllipsisHorizontalIcon from '@sanity/icons/EllipsisHorizontal'
import EyeOpenIcon from '@sanity/icons/EyeOpen'
import LeaveIcon from '@sanity/icons/Leave'
import {Button, Card} from '@sanity/ui'
import {Menu, MenuButton, MenuDivider} from '@sanity/ui/menu'
import {AnimatePresence} from 'motion/react'
import {useCallback, useContext, useEffect, useRef, useState} from 'react'
import type {PreviewBarData} from '../core/data'
import {
  parsePerspective,
  perspectiveTone,
  selectionOf,
  serializePerspective,
  type PreviewPerspective,
} from '../core/perspective'
import {isInspectorShortcut, type PreviewBarMessage} from '../core/protocol'
import {BarPositionContext} from './context'
import {InspectorButton} from './InspectorButton'
import {NativePagePreview, PagePicker, pageFallbackTitle} from './PagePicker'
import {PerspectiveMenu, studioPerspectiveParams, usePerspectiveSwitch} from './PerspectiveMenu'
import {StudioMenuItem} from './StudioMenuItem'
import {StudioTooltip} from './StudioTooltip'
import {ViewportButton} from './ViewportButton'
import {publishedId, store} from './pane-state'
import {fetchCurrentUser, openStudioSignIn, useStudioSession} from './session'
import {ShareMenu, type StudioSharingClient} from './ShareMenu'
import {StudioLayer} from './StudioLayer'
import {
  BarProviders,
  getBarHost,
  INSPECTOR_KEY,
  overflowWhileHovered,
  postToHost,
  readInspector,
  sameSelection,
  SHARED_BAR_CSS,
  useElementWidth,
  useHostOverflow,
  useHostPath,
  useHostRefresh,
  useLiveStatusToasts,
  type SetOverflow,
  useSearchShortcut,
  useToolEditor,
  type PreviewBarOptions,
  type ToolEditorState,
} from './shell'

const TOOL_BAR_CSS = `${SHARED_BAR_CSS}
.visual-editor-bar .preview-bar-layout { gap: 6px; }
.visual-editor-bar { border-bottom: 1px solid var(--card-border-color); container-type: inline-size; }
.visual-editor-bar .preview-bar-center { justify-content: center; width: 100%; }
@container (min-width: 760px) {
  .visual-editor-bar .preview-bar-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  }
  .visual-editor-bar .preview-bar-center { justify-self: center; }
  .visual-editor-bar .preview-bar-end { justify-self: end; }
}
`

export function VisualEditorBar({
  data,
  options,
  native,
  editorState,
  initialPageDocument,
}: {
  data: PreviewBarData
  options: PreviewBarOptions
  native: unknown
  editorState?: ToolEditorState
  initialPageDocument?: {id: string; type: string} | null
}) {
  const path = useHostPath()
  const position = useContext(BarPositionContext)
  useLiveStatusToasts()
  const toolEditor = useToolEditor(true, editorState)
  // `undefined` until the tool has looked the page's document up; `null` when it has none.
  const [toolPage, setToolPage] = useState<{id: string; type: string} | null | undefined>(
    initialPageDocument,
  )
  useEffect(() => {
    return getBarHost().subscribe((message) => {
      if (message.type === 'sanity-visual-editor:page-document') setToolPage(message.document)
    })
  }, [])
  const toolEditorOpen = toolEditor.open
  const [barElement, setBarElement] = useState<HTMLElement | null>(null)
  const barWidth = useElementWidth(barElement)
  const showLabels = barWidth >= 600
  const [perspective, setPerspective] = useState<PreviewPerspective>(() =>
    parsePerspective(data.perspective),
  )
  const refreshHost = useHostRefresh()
  const switchPerspective = usePerspectiveSwitch({
    basePath: data.basePath,
    releases: data.releases,
    perspective,
    onChange: setPerspective,
    onRefresh: refreshHost,
  })
  const setOverflow = useHostOverflow()
  const [searchOpen, setSearchOpen] = useState(false)
  const openSearch = useCallback(() => {
    setOverflow('search', true)
    setSearchOpen(true)
  }, [setOverflow])
  const searchOpenRef = useRef(searchOpen)
  searchOpenRef.current = searchOpen
  const openSearchShortcut = useCallback(() => {
    if (!searchOpenRef.current) openSearch()
  }, [openSearch])
  useSearchShortcut(openSearchShortcut, Boolean(data.search))

  // Inside the Studio the editor is signed in already, so the bar doesn't check.
  const {session, refresh: refreshSession} = useStudioSession(data.projectId, {
    enabled: native === undefined,
  })
  const [signingIn, setSigningIn] = useState(false)
  const cancelSignIn = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelSignIn.current?.(), [])
  const signedIn = native !== undefined || session.status === 'signed-in'
  const [studioReady, setStudioReady] = useState(native !== undefined)
  const [studioSharing, setStudioSharing] = useState<StudioSharingClient | null>(null)
  const studioSearch = signedIn && studioReady && Boolean(data.search)
  const searchTypes = (data.search ?? []).flatMap(({kind}) => (kind === 'route' ? [] : [kind]))

  const [pageDocument, setPageDocument] = useState<{_id: string; _type: string} | null>(null)
  useEffect(() => {
    if (!signedIn || !studioReady || !data.pageDocuments || path === null) return
    let cancelled = false
    fetch(`${data.basePath}/document?${new URLSearchParams({path})}`)
      .then((response) => (response.ok ? response.json() : {document: null}))
      .then(({document}: {document: {_id: string; _type: string} | null}) => {
        if (!cancelled) setPageDocument(document)
      })
      .catch(() => {
        if (!cancelled) setPageDocument(null)
      })
    return () => {
      cancelled = true
    }
  }, [signedIn, studioReady, data.pageDocuments, data.basePath, path])

  const perspectiveRef = useRef({perspective, releases: data.releases, switchPerspective})
  perspectiveRef.current = {perspective, releases: data.releases, switchPerspective}
  useEffect(() => {
    postToHost({
      type: 'sanity-visual-editor:perspective',
      selection: selectionOf(perspective, data.releases),
    })
  }, [perspective, data.releases])
  useEffect(() => {
    function onMessage(message: PreviewBarMessage) {
      if (message.type !== 'sanity-visual-editor:set-perspective') return
      const current = perspectiveRef.current
      if (sameSelection(message.selection, selectionOf(current.perspective, current.releases)))
        return
      current.switchPerspective(message.selection)
    }
    return getBarHost().subscribe(onMessage)
  }, [])

  const [inspector, setInspector] = useState(() => readInspector())
  const toggleInspector = useCallback(() => {
    setOverflow('inspector', false)
    setInspector((active) => !active)
  }, [setOverflow])
  useEffect(() => {
    store('sessionStorage', INSPECTOR_KEY, inspector ? '1' : null)
    postToHost({type: 'sanity-visual-editor:inspector', active: inspector})
  }, [inspector])
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!isInspectorShortcut(event)) return
      event.preventDefault()
      toggleInspector()
    }
    window.addEventListener('keydown', onKeyDown)
    const unsubscribe = getBarHost().subscribe((message) => {
      if (message.type === 'sanity-visual-editor:toggle-inspector') toggleInspector()
    })
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      unsubscribe()
    }
  }, [toggleInspector])

  const [newDocumentOpen, setNewDocumentOpen] = useState(false)
  const [newDocumentAnchor, setNewDocumentAnchor] = useState<HTMLElement | null>(null)
  function toggleNewDocument() {
    setOverflow('new-document-button', false)
    setNewDocumentOpen((open) => !open)
  }
  useEffect(() => {
    setOverflow('new-document', newDocumentOpen)
  }, [newDocumentOpen, setOverflow])
  function createDocument(option: {
    templateId: string
    schemaType: string
    parameters?: Record<string, unknown>
  }) {
    setNewDocumentOpen(false)
    postToHost({
      type: 'sanity-visual-editor:open-document',
      document: {
        id: crypto.randomUUID(),
        type: option.schemaType,
        template: option.templateId,
        templateParameters: option.parameters,
      },
    })
  }

  function openPanel() {
    setOverflow('edit-button', false)
    if (editPressed) {
      postToHost({type: 'sanity-visual-editor:close-editor'})
      return
    }
    if (toolEditor.available !== undefined) {
      postToHost({type: 'sanity-visual-editor:open-editor'})
      return
    }
    if (!pageDocument) return
    postToHost({
      type: 'sanity-visual-editor:open-document',
      document: {id: publishedId(pageDocument._id), type: pageDocument._type},
    })
  }

  // Edit hides while the pane is beside the page. Narrow (`toggle`), the pane replaces the page,
  // so Edit stays and toggles between them, pressed while the document shows.
  const editToggle = toolEditor.toggle === true
  const editPressed = editToggle && toolEditorOpen
  const editAction =
    (toolEditor.available ?? Boolean(pageDocument)) && (!toolEditorOpen || editToggle)
      ? ('tool-pane' as const)
      : null

  function closeStudioSearch() {
    setSearchOpen(false)
    window.setTimeout(() => setOverflow('search', false), 450)
  }

  async function openStudioSearchResult(item: {_id: string; _type: string}) {
    const params = new URLSearchParams({type: item._type, id: item._id})
    const response = await fetch(`${data.basePath}/resolve?${params}`).catch(() => null)
    const {href} = response?.ok ? ((await response.json()) as {href?: string}) : {}
    closeStudioSearch()
    if (href) {
      postToHost({type: 'sanity-visual-editor:navigate', href})
      return
    }
    postToHost({
      type: 'sanity-visual-editor:open-document',
      document: {id: publishedId(item._id), type: item._type},
    })
  }

  function signIn() {
    if (!data.projectId) return
    const projectId = data.projectId
    setSigningIn(true)
    cancelSignIn.current?.()
    cancelSignIn.current = openStudioSignIn(
      data.studioPath,
      () => fetchCurrentUser(projectId).then(Boolean),
      () => {
        cancelSignIn.current = null
        setSigningIn(false)
        void refreshSession()
      },
    )
  }

  const editorParams = studioPerspectiveParams(perspective, data.releases)
  const studioPerspective = editorParams.toString()
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        justifyContent: position === 'top' ? 'flex-start' : 'flex-end',
        width: '100%',
        height: '100%',
      }}
    >
      <Card
        tone={perspectiveTone(perspective, data.releases)}
        as="nav"
        aria-label="Visual Editor"
        padding={3}
        borderBottom={false}
        ref={setBarElement}
        className="preview-bar-card visual-editor-bar"
        style={{width: '100%'}}
      >
        <div className="preview-bar-layout">
          <div className="preview-bar-start">
            {/* Back to this page on the site, where its own bar takes over. A link, so a modifier
                click opens a new tab. */}
            <span style={{display: 'flex'}} {...overflowWhileHovered('exit-tool', setOverflow)}>
              <StudioTooltip content="Exit Visual Editor">
                <Button
                  mode="bleed"
                  padding={2}
                  icon={LeaveIcon}
                  aria-label="Exit Visual Editor"
                  onClick={() => postToHost({type: 'sanity-visual-editor:studio-home'})}
                />
              </StudioTooltip>
            </span>
            {signedIn && studioReady && (
              <span
                style={{display: 'flex'}}
                {...overflowWhileHovered('new-document-button', setOverflow)}
              >
                <StudioTooltip content="Create new document" disabled={newDocumentOpen}>
                  <Button
                    ref={setNewDocumentAnchor}
                    mode="bleed"
                    padding={2}
                    icon={AddIcon}
                    selected={newDocumentOpen}
                    aria-label="Create new document"
                    aria-haspopup="true"
                    aria-expanded={newDocumentOpen}
                    onClick={toggleNewDocument}
                  />
                </StudioTooltip>
              </span>
            )}
            <PerspectiveMenu
              releases={data.releases}
              releasesError={data.releasesError}
              perspective={perspective}
              onOpenChange={(open) => setOverflow('perspective', open)}
              onSelect={switchPerspective}
            />
          </div>
          <div className="preview-bar-center">
            {data.search && (
              <PagePicker
                preview={
                  toolPage ? (
                    <NativePagePreview
                      sanity={native}
                      document={toolPage}
                      fallback={pageFallbackTitle(path)}
                    />
                  ) : null
                }
                path={path}
                loading={toolPage === undefined}
                onOpen={openSearch}
                onHoverChange={(hovered) => setOverflow('page-picker', hovered)}
              />
            )}
          </div>
          <div className="preview-bar-end">
            <InspectorButton
              active={inspector}
              onToggle={toggleInspector}
              onHoverChange={(hovered) => setOverflow('inspector', hovered)}
            />
            <ViewportButton
              onChange={(mode) => postToHost({type: 'sanity-visual-editor:viewport', mode})}
              onOpenChange={(open) => setOverflow('viewport-menu', open)}
              onHoverChange={(hovered) => setOverflow('viewport', hovered)}
            />
            {data.links && (
              <ShareMenu
                sharing={data.sharing}
                path={path ?? '/'}
                perspectiveKey={serializePerspective(perspective)}
                studio={signedIn ? studioSharing : null}
                toolPath={window.location.pathname}
                setOverflow={setOverflow}
              />
            )}
            <MoreMenu path={path} menu={options.menu} setOverflow={setOverflow} />
            {editAction && (
              <span
                style={{display: 'flex', marginLeft: 4}}
                {...overflowWhileHovered('edit-button', setOverflow)}
              >
                <StudioTooltip content={editPressed ? 'Back to the page' : 'Edit this page'}>
                  <Button
                    mode={editPressed ? 'ghost' : 'default'}
                    selected={editPressed}
                    padding={2}
                    text="Edit"
                    aria-label="Edit this page"
                    aria-pressed={editToggle ? editPressed : undefined}
                    onClick={openPanel}
                  />
                </StudioTooltip>
              </span>
            )}
            {!signedIn && session.status === 'signed-out' && (
              <Button
                mode="default"
                padding={2}
                text={signingIn ? 'Signing in…' : 'Sign in'}
                disabled={signingIn}
                onClick={signIn}
              />
            )}
          </div>
        </div>
      </Card>
      {signedIn && (options.studioConfig || native !== undefined) && (
        <div style={{position: 'absolute', width: 0, height: 0}}>
          <StudioLayer
            load={options.studioConfig}
            native={native}
            studioPath={data.studioPath}
            perspective={studioPerspective}
            onPerspectiveChange={switchPerspective}
            onSharingClient={setStudioSharing}
            newDocument={{
              open: newDocumentOpen,
              anchor: newDocumentAnchor,
              onClose: () => setNewDocumentOpen(false),
              onSelect: createDocument,
            }}
            allFieldsGroup={true}
            onReady={() => setStudioReady(true)}
            search={{
              open: studioSearch && searchOpen,
              types: searchTypes,
              onClose: closeStudioSearch,
              onSelect: openStudioSearchResult,
            }}
          />
        </div>
      )}
    </div>
  )
}

/** The Studio document pane's "…" menu, beside Edit. */
function MoreMenu({
  path,
  menu,
  setOverflow,
}: {
  path: string | null
  menu?: PreviewBarOptions['menu']
  setOverflow: SetOverflow
}) {
  const [open, setOpen] = useState(false)
  return (
    <span style={{display: 'flex'}} {...overflowWhileHovered('more-button', setOverflow)}>
      <StudioTooltip content="Show more" disabled={open}>
        <span style={{display: 'flex'}}>
          <MenuButton
            id="visual-editor-more"
            onOpen={() => {
              setOpen(true)
              setOverflow('more', true)
            }}
            onClose={() => {
              setOpen(false)
              setOverflow('more', false)
            }}
            popover={{
              animate: true,
              placement: 'bottom-end',
              fallbackPlacements: ['bottom-start'],
              portal: true,
              tone: 'default',
              zOffset: 3000,
            }}
            button={
              <Button
                mode="bleed"
                padding={2}
                icon={EllipsisHorizontalIcon}
                aria-label="Show more"
              />
            }
            menu={
              <Menu padding={1}>
                <StudioMenuItem icon={EyeOpenIcon} text="View" href={path ?? '/'} />
                {(menu?.code || menu?.editPreferences) && <MenuDivider />}
                {menu?.code && <StudioMenuItem icon={CodeIcon} text="Edit code" href={menu.code} />}
                {menu?.editPreferences && (
                  <StudioMenuItem
                    icon={CogIcon}
                    text="Edit preferences"
                    onClick={menu.editPreferences}
                  />
                )}
              </Menu>
            }
          />
        </span>
      </StudioTooltip>
    </span>
  )
}

export function VisualEditorBarApp({
  data,
  options,
  native,
  editorState,
  pageDocument,
}: {
  data: PreviewBarData
  options: PreviewBarOptions
  native: unknown
  editorState?: ToolEditorState
  pageDocument?: {id: string; type: string} | null
}) {
  return (
    <BarProviders data={data} position="top" css={TOOL_BAR_CSS}>
      <VisualEditorBar
        data={data}
        options={options}
        native={native}
        editorState={editorState}
        initialPageDocument={pageDocument}
      />
    </BarProviders>
  )
}
