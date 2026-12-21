// The Studio's global perspective switcher, rebuilt for the preview bar from `@sanity/ui`. The pill
// follows the classic navbar's `ReleasesNav` in `sanity@7.1` (`ReleasesToolLink`,
// `CurrentGlobalPerspectiveLabel`, `AnimatedTextWidth`, the chevron `MenuButton`); the menu follows
// `ReleasesMenu`, `ReleaseTypeMenuSection`, `ReleasesMenuItem` and `ReleaseAvatar`; behaviour (which layers show, how they stack, when the eye
// toggle appears) follows `ReleasesList`, with the shared rules in `$sanity/perspective`.
import AddIcon from '@sanity/icons/Add'
import BoltIcon from '@sanity/icons/Bolt'
import CalendarIcon from '@sanity/icons/Calendar'
import ChevronDownIcon from '@sanity/icons/ChevronDown'
import ClockIcon from '@sanity/icons/Clock'
import DotIcon from '@sanity/icons/Dot'
import EyeClosedIcon from '@sanity/icons/EyeClosed'
import EyeOpenIcon from '@sanity/icons/EyeOpen'
import LockIcon from '@sanity/icons/Lock'
import SearchIcon from '@sanity/icons/Search'
import {Box, Button, Card, Flex, Label, Text, TextInput, type ButtonTone} from '@sanity/ui'
import {Menu, MenuButton, MenuItem} from '@sanity/ui/menu'
import {motion} from 'motion/react'
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import {
  BoltSmallIcon,
  CircleSmallIcon,
  ClockSmallIcon,
  RingIcon,
  UnknownSmallIcon,
} from './layer-icons'
import {StudioMenuItem} from './StudioMenuItem'
import {StudioTooltip} from './StudioTooltip'
import {
  DRAFTS,
  PUBLISHED,
  RELEASE_TYPES,
  isScheduledDraft,
  perspectiveStack,
  releaseIdOf,
  releaseTone,
  selectionOf,
  type PreviewPerspective,
  type ReleaseDocument,
  type ReleaseType,
} from '../core/perspective'
import {useBarData, useBarPlacement} from './context'
import {postToHost} from './shell'

const GROUP_LABELS: Record<ReleaseType, string> = {
  asap: 'As soon as possible',
  scheduled: 'At time',
  undecided: 'Undecided',
}
const UNTITLED = 'Untitled release'
/** `ReleasesMenuItemIndicator` geometry: the stack line sits 20px from the row's left edge, meets
 *  each icon 16.5px down, starts 3px above that on the first row, and bridges the 4px row gap. */
const LINE_LEFT = 20
const LINE_IN_RANGE_HEIGHT = 16.5
const LINE_BOTTOM = 4
/** Drafts reaches 12px further, across its section's padding and border to the next section. */
const LINE_DEFAULT_BOTTOM = LINE_BOTTOM + 12
/** A release type's label carries the line from 8px above it to 4px below. */
const LINE_LABEL_TOP = 8

type Layer =
  | {kind: 'published'; id: string; title: string}
  | {kind: 'drafts'; id: string; title: string}
  | {kind: 'release'; id: string; title: string; release: ReleaseDocument}

export type PerspectiveMenuProps = {
  releases: ReleaseDocument[]
  releasesError: boolean
  perspective: PreviewPerspective
  onOpenChange: (open: boolean) => void
  /**
   * The avatar link is hovered or focused: its tooltip opens past the bar, so the frame must grow
   * (`overflowWhileHovered`).
   */
  onTooltipChange?: (visible: boolean) => void
  /** Switches to a selection (`usePerspectiveSwitch`). */
  onSelect: (next: PerspectiveSelection) => void
  /**
   * Where the bar is: on the site, Studio links open in a new tab; in the Visual Editor tool they
   * go through the Studio's router.
   */
  mode?: 'site' | 'tool'
  /**
   * Shows the current perspective as the document pane's version chip, with no menu: for guests
   * on a shared preview link, who see the page in the perspective it was shared in.
   */
  readOnly?: boolean
  /**
   * With `readOnly`: the Studio path of the page's document (an edit intent), where the Published
   * and Drafts chips go.
   */
  documentPath?: string
  /** With `readOnly`: the page's published and draft versions, for their chips' tooltips. */
  documentVersions?: DocumentVersions
}

/** The page's published and draft versions' timestamps, from `<basePath>/document`. */
export type DocumentVersions = {
  published: {_updatedAt?: string} | null
  draft: {_createdAt?: string; _updatedAt?: string} | null
}

/** A menu selection: the chosen layer and the layers hidden with the eye toggle. */
export type PerspectiveSelection = {selected: string; excluded: string[]}

/**
 * Switching perspective, for the menu and for the document pane's Published / Draft chips.
 * Optimistic: the bar shows the new stack (chip, dots, stack lines, tone) at once, built with the
 * same `perspectiveStack` the endpoint uses. The cookie is stored in the background, then the host
 * reruns the page's queries in place. Switches save one after another, so the cookie always ends
 * on the last one; only the latest refreshes, and a failed one puts the bar back.
 */
export function usePerspectiveSwitch({
  basePath,
  releases,
  perspective,
  onChange,
  onRefresh,
}: PerspectiveSwitchState & {basePath: string}) {
  const current = useRef<PerspectiveSwitchState>({perspective, releases, onChange, onRefresh})
  current.current = {perspective, releases, onChange, onRefresh}
  return useMemo(() => createPerspectiveSwitch(basePath, () => current.current), [basePath])
}

export type PerspectiveSwitchState = {
  releases: ReleaseDocument[]
  perspective: PreviewPerspective
  /** Shows a stack in the bar: the optimistic one, then the server's, or the old one on failure. */
  onChange: (perspective: PreviewPerspective) => void
  /** Reruns the storefront's queries once the server has stored the latest switch. */
  onRefresh: () => Promise<void>
}

/**
 * `usePerspectiveSwitch` without React. Returns the switch, which resolves once its save (not the
 * page's refresh) has settled. Saves are chained; the refresh runs outside the chain, so a page
 * that never answers `refreshed` can't hold later switches back.
 */
export function createPerspectiveSwitch(
  basePath: string,
  state: () => PerspectiveSwitchState,
): (next: PerspectiveSelection) => Promise<void> {
  let saves: Promise<void> = Promise.resolve()
  let latest = 0
  return (next) => {
    const {perspective: previous, releases: list, onChange: show} = state()
    const request = ++latest
    show(perspectiveStack({selected: next.selected, releases: list, excluded: next.excluded}))

    saves = saves.then(async () => {
      try {
        const response = await fetch(`${basePath}/perspective`, {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify(next),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const {perspective: stored} = (await response.json()) as {
          perspective: PreviewPerspective
        }
        if (request !== latest) return
        // The server builds the stack from fresh release data; it wins if a release changed.
        state().onChange(stored)
      } catch (err) {
        console.error('Preview bar: could not change perspective', err)
        if (request === latest) state().onChange(previous)
        return
      }
      // Not awaited: the cookie is stored, and the next switch shouldn't wait on the page.
      state()
        .onRefresh()
        .catch((err) => console.error('Preview bar: could not refresh the page', err))
    })
    return saves
  }
}

/** "Monday at 2:00 AM" within a week, "Dec 1 at 2:00 AM" (plus year if not this year) after. */
function formatPublishDate(value: string) {
  const date = new Date(value)
  const now = new Date()
  const time = date.toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})
  const days = (date.getTime() - now.getTime()) / 86_400_000
  const day =
    days >= 0 && days < 7
      ? date.toLocaleDateString(undefined, {weekday: 'long'})
      : date.toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
          ...(date.getFullYear() === now.getFullYear() ? {} : {year: 'numeric'}),
        })
  return `${day} at ${time}`
}

function layerTone(layer: Layer) {
  if (layer.kind === 'published') return 'positive'
  if (layer.kind === 'drafts') return 'caution'
  return releaseTone(layer.release)
}

function smallIcon(layer: Layer) {
  const type = layer.kind === 'release' ? layer.release.metadata.releaseType : undefined
  if (layer.kind === 'published') return <CircleSmallIcon />
  if (layer.kind === 'drafts') return <RingIcon />
  if (type === 'asap') return <BoltSmallIcon />
  if (type === 'scheduled') return <ClockSmallIcon />
  return <UnknownSmallIcon />
}

/**
 * `ReleaseAvatarIcon` at `size="small"`, `fontSize={2}` (ring for drafts, dot for published,
 * bolt/clock/unknown by release type), tinted `--card-badge-<tone>-icon-color`. Sanity UI's `Text`
 * colours `[data-sanity-icon]` with `--card-icon-color`; set that, as `ReleaseAvatarIcon` does.
 */
function LayerIcon({layer}: {layer: Layer}) {
  const color = `var(--card-badge-${layerTone(layer)}-icon-color)`
  return (
    <Text size={2} style={{'--card-icon-color': color} as CSSProperties}>
      {smallIcon(layer)}
    </Text>
  )
}

/**
 * The same icon as a button's `icon`: the 25px icon with `ReleaseAvatarIcon`'s -0.4375rem margin,
 * so `padding={2}` makes the Studio's 27px round avatar. The svg is the `Text`'s own child, so its
 * line trim works as for the Studio's `Icon`.
 */
function AvatarIcon({layer}: {layer: Layer}) {
  const color = `var(--card-badge-${layerTone(layer)}-icon-color)`
  const props = {
    className: 'preview-bar-avatar-icon',
    style: {'--card-icon-color': color, color} as CSSProperties,
  }
  const type = layer.kind === 'release' ? layer.release.metadata.releaseType : undefined
  if (layer.kind === 'published') return <CircleSmallIcon {...props} />
  if (layer.kind === 'drafts') return <RingIcon {...props} />
  if (type === 'asap') return <BoltSmallIcon {...props} />
  if (type === 'scheduled') return <ClockSmallIcon {...props} />
  return <UnknownSmallIcon {...props} />
}

/** `ReleaseAvatarIcon` at its default size: a dot for Published, Drafts and Undecided. */
function ChipIcon({layer}: {layer: Layer}) {
  const color = `var(--card-badge-${layerTone(layer)}-icon-color)`
  const style = {'--card-icon-color': color, color} as CSSProperties
  const type = layer.kind === 'release' ? layer.release.metadata.releaseType : undefined
  if (type === 'asap') return <BoltIcon style={style} />
  if (type === 'scheduled') return <ClockIcon style={style} />
  return <DotIcon style={style} />
}

/** The document pane's `DATE_TIME_FORMAT`: "Dec 17, 2026, 7:04 PM". */
function formatDateTime(value: string) {
  return new Date(value).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})
}

/**
 * The document pane's chip tooltips: Published and Draft from the page's versions (none when the
 * bar doesn't know the page's document), a release by its type (`TooltipContent`).
 */
function chipTooltip(layer: Layer, versions: DocumentVersions | undefined) {
  if (layer.kind === 'published') {
    if (!versions) return null
    const at = versions.published?._updatedAt
    return at ? `Published ${formatDateTime(at)}` : 'Not published'
  }
  if (layer.kind === 'drafts') {
    if (!versions) return null
    const {draft} = versions
    if (!draft) return 'No edits'
    if (draft._updatedAt) return `Edited ${formatDateTime(draft._updatedAt)}`
    return draft._createdAt ? `Created ${formatDateTime(draft._createdAt)}` : 'No edits'
  }
  const {release} = layer
  if (release.state === 'archived') return 'This release is archived and cannot be edited.'
  switch (release.metadata.releaseType) {
    case 'asap':
      return 'As soon as possible'
    case 'scheduled': {
      const at = release.publishAt || release.metadata.intendedPublishAt
      if (!at) return null
      const date = formatPublishDate(at)
      return release.state === 'active' ? `Intended for ${date}` : `Scheduled for ${date}`
    }
    default:
      return 'Undecided'
  }
}

/** `ReleasesNavContainer`'s layout: 2px padding and gap, a -4px block margin. */
export const PILL_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  padding: 2,
  margin: '-4px 0',
}

/**
 * `AnimatedTextWidth`: the label's width springs to the new text's (`bounce: 0`, 0.3s) when the
 * perspective changes, clipped while it moves.
 */
export function AnimatedTextWidth({text, children}: {text: string; children: ReactNode}) {
  const textRef = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState<number | null>(null)
  const [animating, setAnimating] = useState(false)
  useLayoutEffect(() => {
    if (textRef.current) setWidth(textRef.current.offsetWidth)
  }, [text])
  return (
    <motion.div
      style={{display: 'inline-block', verticalAlign: 'top', width: width ?? 'auto'}}
      animate={{width: width || 'auto'}}
      transition={{type: 'spring', bounce: 0, duration: 0.3}}
      onAnimationStart={() => setAnimating(true)}
      onAnimationComplete={() => setAnimating(false)}
    >
      <div style={{overflow: animating ? 'hidden' : 'visible'}}>
        <span
          ref={textRef}
          style={{display: 'inline-block', whiteSpace: 'nowrap', verticalAlign: 'top'}}
        >
          {children}
        </span>
      </div>
    </motion.div>
  )
}

/**
 * A link into the Studio: a new tab from the site; inside the Visual Editor tool, the Studio's
 * router (no reload). A modifier click is left to the browser.
 */
function studioLinkProps(studioPath: string, path: string, mode: 'site' | 'tool') {
  const inTool = mode === 'tool'
  return {
    as: 'a' as const,
    href: `${studioPath}${path}`,
    target: inTool ? undefined : '_blank',
    rel: inTool ? undefined : 'noopener',
    onClick(event: MouseEvent<HTMLElement>) {
      if (!inTool || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
      event.preventDefault()
      postToHost({type: 'sanity-visual-editor:studio-link', path})
    },
  }
}

/** The stack line through the layers that make up the current perspective. */
/**
 * `ReleasesMenuItemIndicator`: the stack line. Inside the row it is drawn in the row's own colours
 * (so a selected or hovered row tints it, as the Studio's does); the gap below the row, to the next
 * row or section, is drawn outside it in the menu's colours.
 */
function RangeLine({
  position,
  part,
  extend = LINE_BOTTOM,
}: {
  position: 'first' | 'within' | 'last' | undefined
  /** `row` goes inside the `MenuItem`; `gap` goes after it. */
  part: 'row' | 'gap'
  /** How far below the row the gap segment reaches. */
  extend?: number
}) {
  if (!position || (part === 'gap' && position === 'last')) return null
  const style: CSSProperties =
    part === 'gap'
      ? {top: '100%', height: extend}
      : {
          top: position === 'first' ? LINE_IN_RANGE_HEIGHT - 3 : 0,
          bottom: position === 'last' ? `calc(100% - ${LINE_IN_RANGE_HEIGHT}px)` : 0,
        }
  return (
    <span
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: LINE_LEFT,
        width: 1,
        background: 'var(--card-border-color)',
        pointerEvents: 'none',
        ...style,
      }}
    />
  )
}

export function PerspectiveMenu({
  releases,
  releasesError,
  perspective,
  onOpenChange,
  onSelect,
  mode = 'site',
  readOnly = false,
  documentPath,
  documentVersions,
  onTooltipChange,
}: PerspectiveMenuProps) {
  const {basePath, studioPath} = useBarData()
  const place = useBarPlacement()
  const [filter, setFilter] = useState('')
  const {selected, excluded} = useMemo(
    () => selectionOf(perspective, releases),
    [perspective, releases],
  )

  // Menu order: published, drafts, then ASAP → at time → undecided, without Scheduled Drafts.
  const layers = useMemo<Layer[]>(() => {
    const listed = releases.filter((release) => !isScheduledDraft(release))
    return [
      {kind: 'published', id: PUBLISHED, title: 'Published'},
      {kind: 'drafts', id: DRAFTS, title: 'Drafts'},
      ...RELEASE_TYPES.flatMap((type) =>
        listed
          .filter((release) => release.metadata.releaseType === type)
          .map((release) => ({
            kind: 'release' as const,
            id: releaseIdOf(release),
            title: release.metadata.title || UNTITLED,
            release,
          })),
      ),
    ]
  }, [releases])

  const query = filter.trim().toLowerCase()
  const visible = query
    ? layers.filter((layer) => layer.title.toLowerCase().includes(query))
    : layers
  const selectedLayer = layers.find((layer) => layer.id === selected) ?? layers[1]
  const lastIndex = selected === PUBLISHED ? 0 : layers.indexOf(selectedLayer)

  // `CurrentGlobalPerspectiveLabel`: Published and Drafts as text; a release as a link to it
  // (`ReleasesLink`, at most 180px), carrying the perspective along as the Studio's intent does.
  const releaseId = selectedLayer.kind === 'release' ? selectedLayer.id : null
  const label = (
    <AnimatedTextWidth text={selectedLayer.title}>
      {releaseId && !readOnly ? (
        <Button
          {...studioLinkProps(
            studioPath,
            `/releases/${encodeURIComponent(releaseId)}?${studioPerspectiveParams(perspective, releases)}`,
            mode,
          )}
          mode="bleed"
          padding={2}
          radius="full"
          style={{maxWidth: 180}}
          text={selectedLayer.title}
        />
      ) : (
        <Box padding={2} style={{userSelect: 'none', overflow: 'hidden'}}>
          <Text size={1} weight="medium" textOverflow="ellipsis" as="div">
            {selectedLayer.title}
          </Text>
        </Box>
      )}
    </AnimatedTextWidth>
  )

  // `ReleasesToolLink`: the perspective's avatar, a round link to the releases tool.
  // A fixed 27px round box with the icon centred in it: the Studio's avatar button. Drawn as the
  // button's children rather than its `icon`, whose text trim squashes the box to 23px.
  const avatarIcon = (
    <span className="preview-bar-avatar">
      <AvatarIcon layer={selectedLayer} />
    </span>
  )
  const avatar = readOnly ? (
    avatarIcon
  ) : (
    <span
      style={{display: 'flex'}}
      onMouseEnter={() => onTooltipChange?.(true)}
      onMouseLeave={() => onTooltipChange?.(false)}
      onFocus={() => onTooltipChange?.(true)}
      onBlur={() => onTooltipChange?.(false)}
    >
      <StudioTooltip content="View scheduling">
        <Button
          {...studioLinkProps(studioPath, '/releases', mode)}
          className="preview-bar-oversized"
          mode="bleed"
          padding={0}
          radius="full"
          aria-label="View scheduling"
        >
          {avatarIcon}
        </Button>
      </StudioTooltip>
    </span>
  )

  if (readOnly) {
    // The document pane's `VersionChip` (`Chip`): a round bleed button, 8px around the icon and
    // 12px after the title, in the perspective's tone, bordered, tinted only on hover. A release
    // opens in the Studio; Published and Drafts open the page's document in that perspective.
    const tooltip = chipTooltip(selectedLayer, documentVersions)
    const chipProps = {
      mode: 'bleed' as const,
      // Drafts' chip is amber when the page has a draft and neutral when it has none (default
      // while that's unknown); its dot is amber either way.
      tone: (selectedLayer.kind === 'drafts'
        ? documentVersions
          ? documentVersions.draft
            ? 'caution'
            : 'neutral'
          : 'default'
        : layerTone(selectedLayer)) as ButtonTone,
      paddingY: 2,
      paddingLeft: 2,
      paddingRight: 3,
      gap: 2,
      radius: 'full' as const,
      icon: <ChipIcon layer={selectedLayer} />,
      // The pane's chip says "Draft" where the navbar says "Drafts".
      text: selectedLayer.kind === 'drafts' ? 'Draft' : selectedLayer.title,
      style: {flex: 'none', maxWidth: 220},
      'aria-label': `Perspective: ${selectedLayer.kind === 'drafts' ? 'Draft' : selectedLayer.title}`,
    }
    const params = studioPerspectiveParams(perspective, releases).toString()
    const target = releaseId
      ? `/releases/${encodeURIComponent(releaseId)}?${params}`
      : documentPath && (params ? `${documentPath}?${params}` : documentPath)
    const chip = target ? (
      <Button {...chipProps} {...studioLinkProps(studioPath, target, mode)} />
    ) : (
      <Button
        {...chipProps}
        as="div"
        role="status"
        style={{...chipProps.style, cursor: 'default'}}
      />
    )
    // `ChipButtonContainer`: carries the bar's border colour into the button, which draws it.
    const bordered = <span className="preview-bar-chip">{chip}</span>
    if (!tooltip) return bordered
    return (
      <span
        style={{display: 'flex'}}
        onMouseEnter={() => onTooltipChange?.(true)}
        onMouseLeave={() => onTooltipChange?.(false)}
        onFocus={() => onTooltipChange?.(true)}
        onBlur={() => onTooltipChange?.(false)}
      >
        <StudioTooltip content={tooltip}>{bordered}</StudioTooltip>
      </span>
    )
  }

  function rangePosition(index: number) {
    if (query || lastIndex === 0) return undefined
    if (index === 0) return 'first' as const
    if (index === lastIndex) return 'last' as const
    return index < lastIndex ? ('within' as const) : undefined
  }

  /** `ReleasesMenuItem`'s `canReleaseBeExcluded`. */
  function canExclude(layer: Layer, index: number) {
    if (layer.kind === 'published') return false
    if (layer.kind === 'drafts') return selectedLayer.kind === 'release'
    // `isReleaseScheduledOrScheduling`: a locked release, not every release with a time.
    if (layer.release.state === 'scheduled' || layer.release.state === 'scheduling') return false
    const position = rangePosition(index)
    return position === 'first' || position === 'within'
  }

  function apply(next: PerspectiveSelection) {
    onSelect(next)
  }

  function toggleExcluded(event: MouseEvent, id: string) {
    event.preventDefault()
    event.stopPropagation()
    const nextExcluded = excluded.includes(id)
      ? excluded.filter((name) => name !== id)
      : [...excluded, id]
    apply({selected, excluded: nextExcluded})
  }

  /** `ReleasesMenuItem`. */
  function renderLayer(layer: Layer) {
    const index = layers.indexOf(layer)
    const active = layer.id === selectedLayer.id
    const hidden = selectedLayer.kind === 'release' && excluded.includes(layer.id)
    const publishAt =
      layer.kind === 'release' && layer.release.metadata.releaseType === 'scheduled'
        ? layer.release.publishAt || layer.release.metadata.intendedPublishAt
        : null
    const locked =
      layer.kind === 'release' &&
      (layer.release.state === 'scheduled' || layer.release.state === 'scheduling')
    const position = rangePosition(index)
    return (
      <Box key={layer.id} style={{position: 'relative'}}>
        <RangeLine
          position={position}
          part="gap"
          extend={layer.kind === 'drafts' ? LINE_DEFAULT_BOTTOM : LINE_BOTTOM}
        />
        <MenuItem
          selected={active}
          padding={1}
          style={{position: 'relative'}}
          onClick={() => {
            if (!active) apply({selected: layer.id, excluded})
          }}
        >
          <RangeLine position={position} part="row" />
          <Flex align="flex-start" gap={1}>
            {/* `IconWrapperBox`: paddingX 3 / paddingY 2, the icon on the row's own background,
                which hides the stack line behind it; faded out when the layer is hidden. */}
            <Flex
              flex="none"
              paddingX={3}
              paddingY={2}
              className="preview-bar-layer-icon"
              style={{opacity: hidden ? 0 : 1}}
            >
              <LayerIcon layer={layer} />
            </Flex>
            <Flex
              direction="column"
              flex={1}
              gap={2}
              paddingY={2}
              paddingRight={2}
              style={{flexBasis: '0%', minWidth: 0, maxWidth: 200, opacity: hidden ? 0.5 : 1}}
            >
              <Text
                size={1}
                weight="medium"
                textOverflow="ellipsis"
                style={{minWidth: 0, color: 'inherit'}}
              >
                {layer.title}
              </Text>
              {publishAt && (
                <Text size={1} muted style={{color: 'inherit'}}>
                  {formatPublishDate(publishAt)}
                </Text>
              )}
            </Flex>
            <Box flex="none">
              {canExclude(layer, index) && (
                // `ToggleLayerButton`: shows on the row under the pointer, or while hidden.
                <StudioTooltip content="Hide release">
                  <Button
                    as="span"
                    mode="bleed"
                    padding={2}
                    className="preview-bar-layer-toggle"
                    data-visible={hidden ? '' : undefined}
                    icon={hidden ? EyeClosedIcon : EyeOpenIcon}
                    aria-label={hidden ? 'Show release' : 'Hide release'}
                    onClick={(event: MouseEvent) => toggleExcluded(event, layer.id)}
                  />
                </StudioTooltip>
              )}
              {locked && (
                <Box padding={2}>
                  <Text size={1} muted>
                    <LockIcon />
                  </Text>
                </Box>
              )}
            </Box>
          </Flex>
        </MenuItem>
      </Box>
    )
  }

  const systemLayers = visible.filter((layer) => layer.kind !== 'release')
  const groups = RELEASE_TYPES.map((type) => ({
    type,
    items: visible.filter(
      (layer) => layer.kind === 'release' && layer.release.metadata.releaseType === type,
    ),
  })).filter((group) => group.items.length > 0)

  // `ReleasesNavContainer`: a bordered pill (2px padding and gap, -4px block margin) with
  // `ReleasesToolLink`, `CurrentGlobalPerspectiveLabel`, then the round chevron menu button.
  return (
    <Card
      border
      radius="full"
      tone="inherit"
      flex="none"
      className="preview-bar-perspective"
      style={PILL_STYLE}
    >
      {avatar}
      {label}
      <MenuButton
        id="preview-perspective"
        onOpen={() => onOpenChange(true)}
        onClose={() => {
          setFilter('')
          onOpenChange(false)
        }}
        popover={{
          animate: true,
          placement: place('top-end'),
          fallbackPlacements: [place('top-end'), place('top-start')],
          portal: true,
          constrainSize: true,
          tone: 'default',
          zOffset: 3000,
        }}
        button={
          <Button
            className="preview-bar-oversized"
            mode="bleed"
            padding={2}
            radius="full"
            iconRight={ChevronDownIcon}
            // The Studio's says "Open releases"; this one names the perspective it switches.
            aria-label={`Perspective: ${selectedLayer.title}`}
          />
        }
        menu={
          // The Studio locks the menu to its measured natural width. Row titles truncate, so
          // their min-content is ~0 and the popover would shrink to a sliver; pin the native
          // menu's footprint instead.
          <Menu padding={0} style={{width: 280, maxWidth: 'calc(100vw - 16px)'}}>
            <Box padding={2} style={{borderBottom: '1px solid var(--card-border-color)'}}>
              <TextInput
                fontSize={1}
                radius={2}
                icon={SearchIcon}
                placeholder="Find a version or release"
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
                onKeyDown={(event) => event.stopPropagation()}
              />
            </Box>
            {/* `ReleasesList`: Published and Drafts, each release type, then the links, each a
                section with a border between; the links hide while filtering. */}
            <Flex direction="column" style={{overflowY: 'auto'}}>
              {systemLayers.length > 0 && (
                <Card borderBottom padding={1} className="preview-bar-menu-top">
                  <Flex direction="column" gap={1}>
                    {systemLayers.map(renderLayer)}
                  </Flex>
                </Card>
              )}
              {groups.map((group) => {
                const offset = layers.indexOf(group.items[0])
                const withinStack = !query && offset > 0 && lastIndex >= offset
                return (
                  <Card key={group.type} borderBottom padding={1}>
                    <Flex direction="column" gap={1}>
                      {/* `ReleasesMenuLabelIndicator`: indented to the titles, carrying the
                          stack line through the section break. */}
                      <Box
                        paddingTop={3}
                        paddingBottom={1}
                        style={{position: 'relative', paddingLeft: 41}}
                      >
                        {withinStack && (
                          <span
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              left: LINE_LEFT,
                              top: -LINE_LABEL_TOP,
                              bottom: -LINE_BOTTOM,
                              width: 1,
                              background: 'var(--card-border-color)',
                            }}
                          />
                        )}
                        <Label muted size={1}>
                          {GROUP_LABELS[group.type]}
                        </Label>
                      </Box>
                      <Flex direction="column" gap={1}>
                        {group.items.map(renderLayer)}
                      </Flex>
                    </Flex>
                  </Card>
                )
              })}
              {query && visible.length === 0 && (
                // `FilterNoMatches`.
                <Box paddingX={3} paddingBottom={2}>
                  <Box padding={2}>
                    <Text size={1} muted>
                      Nothing matches "{filter.trim()}"
                    </Text>
                  </Box>
                </Box>
              )}
              {releasesError && (
                <Box padding={3}>
                  <Text size={1} muted>
                    Couldn’t load content releases.
                  </Text>
                </Box>
              )}
              {!query && (
                // Footer links: the Studio's own MenuItem wrapper (paddingX 3, paddingY 3) in a
                // section padded 8px across and 4px down, with a 4px gap.
                <Card borderTop paddingX={2} paddingY={1} className="preview-bar-menu-bottom">
                  <Flex direction="column" gap={1}>
                    <StudioMenuItem
                      href={`${studioPath}/intent/releases-scheduled-drafts/view=drafts/`}
                      icon={CalendarIcon}
                      text="View Scheduled Drafts"
                    />
                    <StudioMenuItem
                      href={`${studioPath}/intent/release/`}
                      icon={CalendarIcon}
                      text="View Content Releases"
                    />
                    <StudioMenuItem
                      href={`${studioPath}/intent/release/`}
                      icon={AddIcon}
                      text="New release"
                    />
                  </Flex>
                </Card>
              )}
            </Flex>
          </Menu>
        }
      />
    </Card>
  )
}

/** Studio URL search params that carry this perspective into the Visual Editor. */
export function studioPerspectiveParams(
  perspective: PreviewPerspective,
  releases: ReleaseDocument[],
) {
  const {selected, excluded} = selectionOf(perspective, releases)
  const params = new URLSearchParams()
  if (selected !== DRAFTS) params.set('perspective', selected)
  if (excluded.length) params.set('excludedPerspectives', excluded.join(','))
  return params
}
