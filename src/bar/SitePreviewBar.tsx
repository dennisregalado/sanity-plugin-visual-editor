import EllipsisHorizontalIcon from '@sanity/icons/EllipsisHorizontal'
import EyeClosedIcon from '@sanity/icons/EyeClosed'
import LeaveIcon from '@sanity/icons/Leave'
import {Button, Card} from '@sanity/ui'
import {Menu, MenuButton} from '@sanity/ui/menu'
import {useCallback, useContext, useEffect, useRef, useState} from 'react'
import type {PreviewBarData} from '../core/data'
import {
  parsePerspective,
  perspectiveTone,
  serializePerspective,
  type PreviewPerspective,
} from '../core/perspective'
import {type PaneSide} from '../core/protocol'
import {useBarData, useBarPlacement} from './context'
import {fetchCurrentUser, openStudioSignIn, useStudioSession} from './session'
import {useDocumentPaneState} from './pane-state'
import {PerspectiveMenu, studioPerspectiveParams, usePerspectiveSwitch} from './PerspectiveMenu'
import {StudioMenuItem} from './StudioMenuItem'
import {StudioTooltip} from './StudioTooltip'
import {ShareMenu, type StudioSharingClient} from './ShareMenu'
import {StudioLayer} from './StudioLayer'
import {
  BarProviders,
  Brand,
  overflowWhileHovered,
  postToHost,
  SHARED_BAR_CSS,
  useElementWidth,
  useHostOverflow,
  useHostPath,
  useHostRefresh,
  useLiveStatusToasts,
  usePaneOverlays,
  usePaneShortcut,
  useSearchShortcut,
  type DocumentPaneOptions,
  type PreviewBarOptions,
  type SetOverflow,
} from './shell'
import {BarPositionContext} from './context'

const SITE_BAR_CSS = `${SHARED_BAR_CSS}
.site-preview-bar.preview-bar-wide .preview-bar-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
}
.site-preview-bar.preview-bar-wide .preview-bar-center { justify-self: center; }
.site-preview-bar.preview-bar-wide .preview-bar-end { justify-self: end; }
`

function MoreMenu({setOverflow}: {setOverflow: SetOverflow}) {
  const {basePath} = useBarData()
  const place = useBarPlacement()
  const [exiting, setExiting] = useState(false)
  const [open, setOpen] = useState(false)

  async function exitPreview() {
    setExiting(true)
    try {
      const response = await fetch(`${basePath}/exit`, {method: 'POST'})
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      postToHost({type: 'sanity-visual-editor:refresh'})
    } catch (err) {
      console.error('Preview bar: could not exit preview', err)
      setExiting(false)
    }
  }

  return (
    <span style={{display: 'flex'}} {...overflowWhileHovered('more-button', setOverflow)}>
      <StudioTooltip content="Show more" disabled={open}>
        <span style={{display: 'flex'}}>
          <MenuButton
            id="preview-bar-more"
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
              placement: place('top-end'),
              fallbackPlacements: [place('top-start')],
              portal: true,
              tone: 'default',
              zOffset: 3000,
            }}
            button={
              <Button
                mode="bleed"
                padding={2}
                icon={EllipsisHorizontalIcon}
                aria-label="More preview options"
              />
            }
            menu={
              <Menu padding={1}>
                <StudioMenuItem
                  icon={EyeClosedIcon}
                  text="Hide bar"
                  onClick={() => postToHost({type: 'sanity-visual-editor:hide'})}
                />
                <StudioMenuItem
                  icon={LeaveIcon}
                  text="Exit preview"
                  disabled={exiting}
                  onClick={() => void exitPreview()}
                />
              </Menu>
            }
          />
        </span>
      </StudioTooltip>
    </span>
  )
}

export function SitePreviewBar({
  data,
  options,
}: {
  data: PreviewBarData
  options: PreviewBarOptions
}) {
  const path = useHostPath()
  const position = useContext(BarPositionContext)
  useLiveStatusToasts()
  const visualEditorTool = options.visualEditor
    ? (typeof options.visualEditor === 'object' && options.visualEditor.tool) || 'visual-editor'
    : null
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
  const editorParams = studioPerspectiveParams(perspective, data.releases)
  const {session, refresh: refreshSession} = useStudioSession(data.projectId)
  const [signingIn, setSigningIn] = useState(false)
  const cancelSignIn = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelSignIn.current?.(), [])
  const signedIn = session.status === 'signed-in'
  const [studioReady, setStudioReady] = useState(false)
  const [studioSharing, setStudioSharing] = useState<StudioSharingClient | null>(null)
  const studioSearch = signedIn && studioReady && Boolean(data.search)
  useSearchShortcut(openSearchShortcut, studioSearch)
  const searchTypes = (data.search ?? []).flatMap(({kind}) => (kind === 'route' ? [] : [kind]))

  const [pageDocument, setPageDocument] = useState<{_id: string; _type: string} | null>(null)
  useEffect(() => {
    if (!options.documentPane || !signedIn || !studioReady || !data.pageDocuments || path === null)
      return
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
  }, [options.documentPane, signedIn, studioReady, data.pageDocuments, data.basePath, path])

  const panelEnabled = Boolean(options.documentPane && options.studioConfig)
  const paneOptions: DocumentPaneOptions =
    typeof options.documentPane === 'object' ? options.documentPane : {}
  const pane = useDocumentPaneState({
    enabled: panelEnabled && signedIn,
    pageDocument,
    setOverflow,
  })
  const paneSide: PaneSide = paneOptions.side === 'right' ? 'right' : 'left'
  const barBesidePanel = pane.open && pane.beside
  useEffect(() => {
    postToHost({
      type: 'sanity-visual-editor:panel',
      open: pane.open,
      width: pane.open ? pane.width : 0,
      side: paneSide,
    })
  }, [pane.open, pane.width, paneSide])
  usePaneOverlays(pane.open, pane.width, paneSide, setOverflow)
  usePaneShortcut(pane.toggle, panelEnabled && signedIn && (pane.open || pane.canOpen))

  function openPanel() {
    setOverflow('edit-button', false)
    pane.openPane()
  }

  const editAction: 'site-pane' | 'tool-link' | null = !signedIn
    ? null
    : visualEditorTool
      ? 'tool-link'
      : panelEnabled && pane.canOpen && !pane.open
        ? 'site-pane'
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
    const id = item._id.replace(/^drafts\./, '').replace(/^versions\.[^.]+\./, '')
    window.open(
      `${data.studioPath}/intent/edit/id=${encodeURIComponent(id)};type=${encodeURIComponent(item._type)}`,
      '_blank',
      'noopener',
    )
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

  const studioPerspective = editorParams.toString()
  editorParams.set('preview', path ?? '/')
  const wideLayout = barWidth >= 1024 && !pane.open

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
        aria-label="Sanity preview"
        padding={3}
        borderTop={position === 'bottom'}
        borderBottom={position === 'top'}
        ref={setBarElement}
        className={
          wideLayout
            ? 'preview-bar-card site-preview-bar preview-bar-wide'
            : 'preview-bar-card site-preview-bar'
        }
        style={
          barBesidePanel
            ? {
                width: `calc(100% - ${pane.width}px)`,
                alignSelf: paneSide === 'right' ? 'flex-start' : 'flex-end',
              }
            : {width: '100%'}
        }
      >
        <div className="preview-bar-layout">
          <div className="preview-bar-start">
            <Brand
              mode="site"
              showTitle={showLabels}
              onSearch={openSearch}
              showSearch={signedIn}
              searchDisabled={!studioSearch}
              newDocument={null}
              setOverflow={setOverflow}
            />
          </div>
          <div className="preview-bar-center">
            <PerspectiveMenu
              releases={data.releases}
              releasesError={data.releasesError}
              perspective={perspective}
              onOpenChange={(open) => setOverflow('perspective', open)}
              onSelect={switchPerspective}
            />
          </div>
          <div className="preview-bar-end">
            {data.links && (
              <ShareMenu
                sharing={data.sharing}
                path={path ?? '/'}
                perspectiveKey={serializePerspective(perspective)}
                studio={signedIn ? studioSharing : null}
                toolPath={`${data.studioPath.replace(/\/$/, '')}/${visualEditorTool ?? 'visual-editor'}`}
                setOverflow={setOverflow}
              />
            )}
            <MoreMenu setOverflow={setOverflow} />
            {editAction && (
              <span style={{display: 'flex'}} {...overflowWhileHovered('edit-button', setOverflow)}>
                <StudioTooltip
                  content="Edit this page"
                  hotkeys={editAction === 'site-pane' ? ['E'] : undefined}
                >
                  {editAction === 'tool-link' ? (
                    <Button
                      as="a"
                      mode="default"
                      padding={2}
                      text="Edit"
                      aria-label="Edit this page"
                      href={`${data.studioPath}/${visualEditorTool}?${editorParams}`}
                      target="_top"
                    />
                  ) : (
                    <Button
                      mode="default"
                      padding={2}
                      text="Edit"
                      aria-label="Edit this page"
                      onClick={openPanel}
                    />
                  )}
                </StudioTooltip>
              </span>
            )}
            {session.status === 'signed-out' ? (
              <Button
                mode="default"
                padding={2}
                text={signingIn ? 'Signing in…' : 'Sign in'}
                disabled={signingIn}
                onClick={signIn}
              />
            ) : panelEnabled || visualEditorTool ? null : (
              <Button
                as="a"
                mode="default"
                padding={2}
                text="Visual Editor"
                aria-label="Visual Editor"
                href={`${data.studioPath}/presentation?${editorParams}`}
                target="_blank"
                rel="noopener"
              />
            )}
          </div>
        </div>
      </Card>
      {signedIn && options.studioConfig && (
        <div style={{position: 'absolute', width: 0, height: 0}}>
          <StudioLayer
            load={options.studioConfig}
            studioPath={data.studioPath}
            perspective={studioPerspective}
            onPerspectiveChange={switchPerspective}
            onSharingClient={setStudioSharing}
            allFieldsGroup={paneOptions.allFieldsGroup !== false}
            panel={
              panelEnabled
                ? {
                    stack: pane.open ? pane.stack : [],
                    onChange: pane.change,
                    width: pane.width,
                    fullHeight: pane.beside,
                    barPosition: position,
                    side: paneSide,
                    resize: pane.resize,
                  }
                : undefined
            }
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

export function SitePreviewBarApp({
  data,
  options,
  position,
}: {
  data: PreviewBarData
  options: PreviewBarOptions
  position: 'top' | 'bottom'
}) {
  return (
    <BarProviders data={data} position={position} css={SITE_BAR_CSS}>
      <SitePreviewBar data={data} options={options} />
    </BarProviders>
  )
}
