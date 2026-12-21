/**
 * The Visual Editor's page picker, beside the perspective switcher in the middle of the bar, like
 * the page menu in Shopify's theme editor, and drawn like the switcher (the Studio's
 * `ReleasesNav`): a bordered pill with the page's 27px round avatar (its type icon), its title
 * (whose width springs between pages), then a round chevron button. The page shows its document's schema type icon and
 * live preview title (as the Studio previews it), or its path; either opens the bar's search
 * to go to another page.
 */
import ChevronDownIcon from '@sanity/icons/ChevronDown'
import DocumentIcon from '@sanity/icons/Document'
import HomeIcon from '@sanity/icons/Home'
import {Button, Card, TextSkeleton} from '@sanity/ui'
import {
  type ComponentType,
  createContext,
  createElement,
  isValidElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react'
import {AnimatedTextWidth, PILL_STYLE} from './PerspectiveMenu'
import {StudioTooltip} from './StudioTooltip'

/** Opens the bar's search: the pill's avatar, title and chevron all do. */
const OpenContext = createContext<() => void>(() => {})

/** The title's widest, as the Studio caps a release's (`ReleasesLink`, 180px). */
const TITLE_MAX_WIDTH = 180

type PreviewModule = {
  useSchema: () => {get: (name: string) => {icon?: unknown; title?: string} | undefined}
  useDocumentPreviewStore: () => {
    observeForPreview: (
      value: {_id: string; _type: string},
      schemaType: unknown,
    ) => {
      subscribe: (next: (result: {snapshot?: {title?: unknown} | null}) => void) => {
        unsubscribe: () => void
      }
    }
  }
}

/**
 * The pill's avatar and title: the icon in a 27px round button (`ReleasesToolLink`'s footprint),
 * then the title as a bleed button (`ReleasesLink`). Both open the search; the chevron is the one
 * keyboard stop, so they stay out of the tab order.
 */
function PageRow({icon, title}: {icon: ReactNode; title: string}) {
  const open = useContext(OpenContext)
  return (
    <>
      <Button
        className="preview-bar-oversized"
        mode="bleed"
        padding={0}
        radius="full"
        tabIndex={-1}
        aria-hidden
        onClick={open}
      >
        <span className="preview-bar-avatar">{icon}</span>
      </Button>
      <AnimatedTextWidth text={title}>
        <Button
          mode="bleed"
          padding={2}
          radius="full"
          tabIndex={-1}
          aria-hidden
          onClick={open}
          style={{maxWidth: TITLE_MAX_WIDTH}}
          text={title}
        />
      </AnimatedTextWidth>
    </>
  )
}

/** The avatar and title's placeholder while the page's document or its title loads. */
function PageRowSkeleton() {
  return (
    <>
      <span className="preview-bar-avatar">
        <TextSkeleton size={1} animated radius={1} style={{width: 13}} />
      </span>
      <span style={{display: 'flex', padding: 8}}>
        <TextSkeleton size={1} animated radius={1} style={{width: 88}} />
      </span>
    </>
  )
}

/** A schema type's icon (a component, an element or an emoji), as the Studio draws it. */
function TypeIcon({icon}: {icon: unknown}) {
  if (isValidElement(icon)) return icon
  if (typeof icon === 'function' || (typeof icon === 'object' && icon !== null))
    return createElement(icon as ComponentType)
  return <DocumentIcon />
}

/**
 * The page's document as the Studio previews it (inside a running Studio only): its schema type's
 * own icon and its live preview title, drawn in the switcher's row rather than the Studio's
 * `Preview` layout, whose padding would make the pill taller than the switcher.
 */
export function NativePagePreview({
  sanity,
  document,
  fallback,
}: {
  sanity: unknown
  document: {id: string; type: string}
  fallback: string
}) {
  const {useSchema, useDocumentPreviewStore} = sanity as PreviewModule
  const schemaType = useSchema().get(document.type)
  const previewStore = useDocumentPreviewStore()
  // `undefined` until the preview store's first snapshot.
  const [title, setTitle] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    setTitle(undefined)
    if (!schemaType) return
    const subscription = previewStore
      .observeForPreview({_id: document.id, _type: document.type}, schemaType)
      .subscribe(({snapshot}) => {
        setTitle(typeof snapshot?.title === 'string' ? snapshot.title : null)
      })
    return () => subscription.unsubscribe()
  }, [previewStore, schemaType, document.id, document.type])
  if (schemaType && title === undefined) return <PageRowSkeleton />
  return (
    <PageRow
      icon={<TypeIcon icon={schemaType?.icon} />}
      title={title ?? schemaType?.title ?? fallback}
    />
  )
}

/** The page picker's fallback label: home or the path. */
export function pageFallbackTitle(path: string | null) {
  const home = path === null || path === '/' || path.startsWith('/?')
  return home ? 'Home page' : (path ?? '/')
}

export function PagePicker({
  preview,
  path,
  loading = false,
  onOpen,
  onHoverChange,
}: {
  /** The page document's preview, when the page has one. */
  preview: ReactNode
  path: string | null
  /** The page's document isn't known yet. */
  loading?: boolean
  onOpen: () => void
  onHoverChange: (hovered: boolean) => void
}) {
  const home = path === null || path === '/' || path.startsWith('/?')
  return (
    <span
      style={{display: 'flex', minWidth: 0}}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      onFocus={() => onHoverChange(true)}
      onBlur={() => onHoverChange(false)}
    >
      <StudioTooltip content="Go to page" hotkeys={['Mod', 'K']}>
        {/* The switcher's `ReleasesNavContainer` pill: 2px padding and gap, -4px block margin. */}
        <Card
          border
          radius="full"
          tone="inherit"
          flex="none"
          className="preview-bar-page"
          style={{...PILL_STYLE, minWidth: 0}}
        >
          <OpenContext.Provider value={onOpen}>
            {preview ??
              (loading ? (
                <PageRowSkeleton />
              ) : (
                <PageRow
                  icon={home ? <HomeIcon /> : <DocumentIcon />}
                  title={pageFallbackTitle(path)}
                />
              ))}
          </OpenContext.Provider>
          <Button
            className="preview-bar-oversized"
            mode="bleed"
            padding={2}
            radius="full"
            iconRight={ChevronDownIcon}
            aria-label="Go to another page"
            onClick={onOpen}
          />
        </Card>
      </StudioTooltip>
    </span>
  )
}
