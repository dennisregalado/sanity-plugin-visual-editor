import EllipsisHorizontalIcon from '@sanity/icons/EllipsisHorizontal'
import EyeClosedIcon from '@sanity/icons/EyeClosed'
import LeaveIcon from '@sanity/icons/Leave'
import {Button, Card} from '@sanity/ui'
import {Menu, MenuButton} from '@sanity/ui/menu'
import {useCallback, type ReactNode, useContext, useEffect, useRef, useState} from 'react'
import type {PreviewBarData} from '../core/data'
import type {PreviewBarLanguage} from '../core/languages'
import {
  parsePerspective,
  perspectiveTone,
  serializePerspective,
  type PreviewPerspective,
} from '../core/perspective'
import {useBarData, useBarPlacement} from './context'
import {fetchCurrentUser, openStudioSignIn, useStudioSession} from './session'
import {
  PerspectiveMenu,
  studioPerspectiveParams,
  usePerspectiveSwitch,
  type DocumentVersions,
} from './PerspectiveMenu'
import {CompactMarketButton, LanguageMenu, useBarLanguages, useMarketSwitch} from './LanguageMenu'
import {PREVIEW_SHEET_CSS, PreviewSheet} from './PreviewSheet'
import {StudioMenuItem} from './StudioMenuItem'
import {StudioTooltip} from './StudioTooltip'
import {ShareMenu, type StudioSharingClient} from './ShareMenu'
import {StudioLayer} from './StudioLayer'
import {
  BarProviders,
  COMPACT_BAR_WIDTH,
  Brand,
  overflowWhileHovered,
  postToHost,
  SHARED_BAR_CSS,
  useElementWidth,
  useHostOverflow,
  useHostPath,
  useHostRefresh,
  useSearchShortcut,
  type PreviewBarClientOptions,
  type SetOverflow,
} from './shell'
import {
  LIVE_STATUS_CSS,
  LiveStatusAnnouncer,
  LiveStatusIcon,
  ReconnectProgress,
  useLiveStatus,
} from './LiveStatus'
import {BarPositionContext} from './context'
import {DEFAULT_VISUAL_EDITOR_TOOL, editActionFor, visualEditorToolFor} from './edit-action'

/** `<basePath>/document`'s answer: the page's document and its versions' timestamps. */
type PageDocument = {_id: string; _type: string} & Partial<DocumentVersions>

const SITE_BAR_CSS = `${SHARED_BAR_CSS}${LIVE_STATUS_CSS}${PREVIEW_SHEET_CSS}
.site-preview-bar.preview-bar-wide .preview-bar-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
}
.site-preview-bar.preview-bar-wide .preview-bar-center { justify-self: center; }
.site-preview-bar.preview-bar-wide .preview-bar-end { justify-self: end; }
`

/** Leaves preview mode, then reruns the page's queries, which removes the bar. */
function useExitPreview() {
  const {basePath} = useBarData()
  const [exiting, setExiting] = useState(false)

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

  return {exiting, exitPreview}
}

function hideBar() {
  postToHost({type: 'sanity-visual-editor:hide'})
}

/**
 * The phone bar's one menu: a `🇺🇸 | EN` button ("…" for a site without markets) that opens the
 * sheet with the market, sharing and the "…" menu's actions.
 */
function PhoneMenu({
  languages,
  path,
  share,
  setOverflow,
}: {
  languages: PreviewBarLanguage[] | null
  path: string | null
  share: ReactNode | null
  setOverflow: SetOverflow
}) {
  const {basePath} = useBarData()
  const [open, setOpen] = useState(false)
  const {exiting, exitPreview} = useExitPreview()
  const {shown, select} = useMarketSwitch({
    basePath,
    languages: languages ?? [],
    path,
    onNavigate: (href) => postToHost({type: 'sanity-visual-editor:navigate', href}),
  })
  useEffect(() => {
    if (!open) return
    setOverflow('sheet', true)
    return () => setOverflow('sheet', false)
  }, [open, setOverflow])

  const button = {
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    selected: open,
    onClick: () => setOpen((current) => !current),
  }
  return (
    <>
      {languages ? (
        <CompactMarketButton language={shown} {...button} />
      ) : (
        <Button
          mode="bleed"
          padding={2}
          icon={EllipsisHorizontalIcon}
          aria-label="More preview options"
          {...button}
        />
      )}
      {open && (
        <PreviewSheet
          markets={languages && {languages, shown, select: (language) => void select(language)}}
          share={share}
          exiting={exiting}
          onExit={() => void exitPreview()}
          onHide={hideBar}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function MoreMenu({setOverflow}: {setOverflow: SetOverflow}) {
  const place = useBarPlacement()
  const {exiting, exitPreview} = useExitPreview()
  const [open, setOpen] = useState(false)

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
                <StudioMenuItem icon={EyeClosedIcon} text="Hide bar" onClick={hideBar} />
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
  options: PreviewBarClientOptions
}) {
  const path = useHostPath()
  const position = useContext(BarPositionContext)
  const liveStatus = useLiveStatus()
  const offline = liveStatus === 'offline'
  const visualEditorTool = visualEditorToolFor(options.visualEditor, data.visualEditorTool)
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

  const editAction = editActionFor({signedIn, tool: visualEditorTool})

  // A guest's Published and Drafts chips open the page's document in the Studio.
  const guest = data.guest === true
  const [pageDocument, setPageDocument] = useState<PageDocument | null>(null)
  useEffect(() => {
    if (!guest || !data.pageDocuments || path === null) return
    let cancelled = false
    fetch(`${data.basePath}/document?${new URLSearchParams({path: path ?? '/'})}`)
      .then((response) => (response.ok ? response.json() : {document: null}))
      .then(({document}: {document: PageDocument | null}) => {
        if (!cancelled) setPageDocument(document)
      })
      .catch(() => {
        if (!cancelled) setPageDocument(null)
      })
    return () => {
      cancelled = true
    }
  }, [guest, data.pageDocuments, data.basePath, path])
  const [sharing, setSharing] = useState(data.sharing)
  const languages = useBarLanguages(data.basePath, data.languages)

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
  const wideLayout = barWidth >= 1024
  const compact = barWidth < COMPACT_BAR_WIDTH
  // Guests on a shared link can't mint links of their own (the server refuses them).
  const canShare = data.links && !data.guest
  const shareProps = {
    sharing,
    onSharingChange: setSharing,
    path: path ?? '/',
    perspectiveKey: serializePerspective(perspective),
    studio: signedIn ? studioSharing : null,
    toolPath: `${data.studioPath.replace(/\/$/, '')}/${visualEditorTool ?? DEFAULT_VISUAL_EDITOR_TOOL}`,
    setOverflow,
  }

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
        tone={offline ? 'critical' : perspectiveTone(perspective, data.releases)}
        data-live-status={liveStatus ?? undefined}
        as="nav"
        aria-label="Sanity preview"
        padding={3}
        borderTop={position === 'bottom'}
        borderBottom={position === 'top'}
        ref={setBarElement}
        className={
          wideLayout
            ? 'preview-bar-card site-preview-bar preview-bar-wide'
            : `preview-bar-card site-preview-bar${compact ? ' preview-bar-compact' : ''}`
        }
        style={{width: '100%'}}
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
              onTooltipChange={(visible) => setOverflow('perspective-avatar', visible)}
              onSelect={switchPerspective}
              readOnly={guest}
              documentVersions={
                pageDocument
                  ? {published: pageDocument.published ?? null, draft: pageDocument.draft ?? null}
                  : undefined
              }
              documentPath={
                pageDocument
                  ? `/intent/edit/id=${encodeURIComponent(pageDocument._id)};type=${encodeURIComponent(pageDocument._type)}`
                  : undefined
              }
            />
            {languages && !compact && (
              <LanguageMenu
                basePath={data.basePath}
                languages={languages}
                path={path}
                onNavigate={(href) => postToHost({type: 'sanity-visual-editor:navigate', href})}
                onOpenChange={(open) => setOverflow('language', open)}
                onHoverChange={(hovered) => setOverflow('language-button', hovered)}
              />
            )}
          </div>
          <div className="preview-bar-end">
            {offline && <LiveStatusIcon setOverflow={setOverflow} />}
            {compact ? (
              <PhoneMenu
                languages={languages}
                path={path}
                share={canShare ? <ShareMenu {...shareProps} inline /> : null}
                setOverflow={setOverflow}
              />
            ) : (
              <>
                {canShare && <ShareMenu {...shareProps} />}
                <MoreMenu setOverflow={setOverflow} />
              </>
            )}
            {editAction && (
              <span style={{display: 'flex'}} {...overflowWhileHovered('edit-button', setOverflow)}>
                <StudioTooltip content="Edit this page">
                  <Button
                    as="a"
                    mode="default"
                    padding={2}
                    text="Edit"
                    aria-label="Edit this page"
                    href={`${data.studioPath}/${visualEditorTool}?${editorParams}`}
                    target="_top"
                  />
                </StudioTooltip>
              </span>
            )}
            {session.status === 'signed-out' && (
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
        {offline && <ReconnectProgress />}
        <LiveStatusAnnouncer status={liveStatus} />
      </Card>
      {signedIn && options.studioConfig && (
        <div style={{position: 'absolute', width: 0, height: 0}}>
          <StudioLayer
            load={options.studioConfig}
            studioPath={data.studioPath}
            perspective={studioPerspective}
            onSharingClient={setStudioSharing}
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
  options: PreviewBarClientOptions
  position: 'top' | 'bottom'
}) {
  return (
    <BarProviders data={data} position={position} css={SITE_BAR_CSS}>
      <SitePreviewBar data={data} options={options} />
    </BarProviders>
  )
}
