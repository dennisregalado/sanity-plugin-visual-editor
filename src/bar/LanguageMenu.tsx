/**
 * The bar's market picker and language label, as in Shopify's theme editor: a pill with the
 * page's market (its country's flag and code) that opens the site's other markets, and beside it
 * the language the page is in. Drawn like the perspective switcher, from `@sanity/ui`. Flags are
 * emoji, so nothing is loaded for them. Shown only for a site with `localization`.
 */
import ChevronDownIcon from '@sanity/icons/ChevronDown'
import SearchIcon from '@sanity/icons/Search'
import TranslateIcon from '@sanity/icons/Translate'
import {Box, Button, Card, Flex, Text, TextInput} from '@sanity/ui'
import {Menu, MenuButton, MenuItem} from '@sanity/ui/menu'
import {type ComponentProps, useEffect, useState} from 'react'
import {
  countryFlag,
  languageOfPath,
  type PreviewBarLanguage,
  swapLanguagePrefix,
} from '../core/languages'
import {useBarPlacement} from './context'
import {AnimatedTextWidth, PILL_STYLE} from './PerspectiveMenu'
import {StudioTooltip} from './StudioTooltip'

/** The emoji for a market without a flag. */
const DEFAULT_MARKET_EMOJI = '🌐'

/** A market's emoji: its `icon`, else its country's flag, else a globe. */
export function marketEmoji(language: PreviewBarLanguage) {
  if (language.icon) return language.icon
  return language.country ? countryFlag(language.country) : DEFAULT_MARKET_EMOJI
}

/** A market's short label: its country code, else its language's. */
function marketCode(language: PreviewBarLanguage) {
  return language.country ?? language.id.toUpperCase()
}

let regionNames: Intl.DisplayNames | null | undefined

/** A market's name in the menu: its country's English name, else its language's title. */
export function marketName(language: PreviewBarLanguage) {
  if (!language.country) return language.title
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(['en'], {type: 'region'})
    } catch {
      regionNames = null
    }
  }
  return regionNames?.of(language.country) ?? language.country
}

/** A language's code as the bar shows it: `EN`, `PT-BR`. */
export function languageCode(language: PreviewBarLanguage) {
  return language.id.toUpperCase()
}

/** An emoji in a size-1 text row, the width of an icon. */
export function Emoji({children}: {children: string}) {
  return (
    <Text size={1}>
      <span aria-hidden style={{display: 'inline-block', minWidth: '1.2em', textAlign: 'center'}}>
        {children}
      </span>
    </Text>
  )
}

/**
 * The site's languages: from the bar's data, or (in the Visual Editor tool, whose data comes from
 * the Studio) from the site's `<basePath>/language`. `null` while unknown and for none.
 */
export function useBarLanguages(
  basePath: string,
  languages: PreviewBarLanguage[] | null | undefined,
  enabled = true,
): PreviewBarLanguage[] | null {
  const [fetched, setFetched] = useState<PreviewBarLanguage[] | null>(null)
  const ask = languages === undefined && enabled
  useEffect(() => {
    if (!ask) return
    let cancelled = false
    fetch(`${basePath}/language`)
      .then((response) => (response.ok ? response.json() : {languages: null}))
      .then((body: {languages?: PreviewBarLanguage[] | null}) => {
        if (!cancelled) setFetched(Array.isArray(body.languages) ? body.languages : null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [ask, basePath])
  return languages === undefined ? fetched : languages
}

/**
 * The page at `path` in `language`: the server finds its translation's own URL, else the same
 * path under the language's prefix.
 */
async function pathInLanguage(
  basePath: string,
  path: string,
  language: PreviewBarLanguage,
  languages: PreviewBarLanguage[],
) {
  const fallback = swapLanguagePrefix(path, languageOfPath(path, languages), language)
  try {
    const response = await fetch(
      `${basePath}/language?${new URLSearchParams({path, language: language.id})}`,
    )
    if (!response.ok) return fallback
    const {href} = (await response.json()) as {href?: unknown}
    return typeof href === 'string' && href.startsWith('/') ? href : fallback
  } catch {
    return fallback
  }
}

/** The page's market, and switching to another: `shown` is the target while a switch is pending. */
export function useMarketSwitch({
  basePath,
  languages,
  path,
  onNavigate,
}: {
  basePath: string
  languages: PreviewBarLanguage[]
  path: string | null
  onNavigate: (href: string) => void
}) {
  const [pending, setPending] = useState<string | null>(null)
  const current = languageOfPath(path ?? '/', languages) ?? languages[0]
  // The page changed: the switch is done
  useEffect(() => setPending(null), [path])

  async function select(language: PreviewBarLanguage) {
    if (language.id === current.id || path === null) return
    setPending(language.id)
    onNavigate(await pathInLanguage(basePath, path, language, languages))
  }

  return {
    current,
    shown: languages.find((language) => language.id === pending) ?? current,
    select,
  }
}

/**
 * The phone bar's one market control: the market pill with the page's language for its label
 * (`🇺🇸 EN ⌄`), all of it one button.
 */
export function CompactMarketButton({
  language,
  flagOnly = false,
  ...props
}: {language: PreviewBarLanguage; flagOnly?: boolean} & Omit<ComponentProps<typeof Button>, 'as'>) {
  return (
    <Card
      border
      radius="full"
      tone="inherit"
      flex="none"
      className="preview-bar-market"
      style={PILL_STYLE}
    >
      <span className="preview-bar-avatar" aria-hidden>
        {marketEmoji(language)}
      </span>
      {!flagOnly && (
        <Box padding={2} style={{userSelect: 'none'}} aria-hidden>
          <Text size={1} weight="medium" as="div">
            {languageCode(language)}
          </Text>
        </Box>
      )}
      <Button
        className="preview-bar-pill-button"
        mode="bleed"
        padding={2}
        radius="full"
        iconRight={ChevronDownIcon}
        aria-label={`Market: ${marketName(language)}, language: ${language.title}`}
        {...props}
      />
    </Card>
  )
}

/** More markets than this, and the picker gets a search field, like the perspective switcher's. */
export const MARKET_SEARCH_THRESHOLD = 3

/** Whether a market matches a search: its country's name or code, or its language's name or code. */
export function marketMatches(language: PreviewBarLanguage, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [marketName(language), language.country, language.title, language.id].some((text) =>
    text?.toLowerCase().includes(q),
  )
}

/** The searchable list's height cap: five rows and half of the sixth, so it reads as scrollable. */
const MARKET_LIST_MAX_HEIGHT = 206

export function LanguageMenu({
  basePath,
  languages,
  path,
  onNavigate,
  onOpenChange,
  onHoverChange,
  compact = false,
  flagOnly = false,
}: {
  basePath: string
  languages: PreviewBarLanguage[]
  path: string | null
  onNavigate: (href: string) => void
  onOpenChange: (open: boolean) => void
  onHoverChange: (hovered: boolean) => void
  /** On a phone: one `🇺🇸 EN ⌄` pill in place of the pill and the language label. */
  compact?: boolean
  /** With `compact`: the flag without the language code, where even that is too wide. */
  flagOnly?: boolean
}) {
  const place = useBarPlacement()
  const {current, shown, select} = useMarketSwitch({basePath, languages, path, onNavigate})
  const [filter, setFilter] = useState('')
  const searchable = languages.length > MARKET_SEARCH_THRESHOLD
  const visible = searchable
    ? languages.filter((language) => marketMatches(language, filter))
    : languages

  const renderMarket = (language: PreviewBarLanguage) => (
    <MenuItem
      key={language.id}
      paddingX={3}
      paddingY={3}
      selected={language.id === current.id}
      onClick={() => void select(language)}
    >
      <Flex align="center" gap={3}>
        <Emoji>{marketEmoji(language)}</Emoji>
        <Box flex={1} style={{minWidth: 0}}>
          <Text size={1} weight="medium" textOverflow="ellipsis">
            {marketName(language)}
          </Text>
        </Box>
        <Text size={1} muted>
          {languageCode(language)}
        </Text>
      </Flex>
    </MenuItem>
  )

  const menuButton = (
    <MenuButton
      id="preview-bar-market"
      onOpen={() => onOpenChange(true)}
      onClose={() => {
        setFilter('')
        onOpenChange(false)
      }}
      popover={{
        animate: true,
        placement: place('top-start'),
        fallbackPlacements: [place('top-end')],
        portal: true,
        constrainSize: true,
        tone: 'default',
        zOffset: 3000,
      }}
      button={
        compact ? (
          <CompactMarketButton language={shown} flagOnly={flagOnly} />
        ) : (
          <Button
            className="preview-bar-oversized"
            mode="bleed"
            padding={2}
            radius="full"
            iconRight={ChevronDownIcon}
            aria-label={`Market: ${marketName(shown)}`}
          />
        )
      }
      menu={
        searchable ? (
          // The perspective switcher's menu: a search field over the list, at a fixed width
          <Menu padding={0} style={{width: 280, maxWidth: 'calc(100vw - 16px)'}}>
            <Box padding={2} style={{borderBottom: '1px solid var(--card-border-color)'}}>
              <TextInput
                fontSize={1}
                radius={2}
                icon={SearchIcon}
                placeholder="Find a market"
                aria-label="Find a market"
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
                onKeyDown={(event) => event.stopPropagation()}
              />
            </Box>
            {/* Only the list scrolls, so the search field stays put; about five rows show.
                    The cap is on a block box: on the flex column itself the rows would shrink. */}
            <Box style={{maxHeight: MARKET_LIST_MAX_HEIGHT, overflowY: 'auto'}}>
              <Flex direction="column" gap={1} padding={1}>
                {visible.map(renderMarket)}
                {visible.length === 0 && (
                  <Box padding={3}>
                    <Text size={1} muted>
                      No markets match
                    </Text>
                  </Box>
                )}
              </Flex>
            </Box>
          </Menu>
        ) : (
          <Menu padding={1} style={{minWidth: 220}}>
            {languages.map(renderMarket)}
          </Menu>
        )
      }
    />
  )

  if (compact) {
    return (
      <span
        style={{display: 'flex', flex: 'none'}}
        onMouseEnter={() => onHoverChange(true)}
        onMouseLeave={() => onHoverChange(false)}
        onFocus={() => onHoverChange(true)}
        onBlur={() => onHoverChange(false)}
      >
        {menuButton}
      </span>
    )
  }

  return (
    <Flex
      align="center"
      gap={2}
      flex="none"
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      onFocus={() => onHoverChange(true)}
      onBlur={() => onHoverChange(false)}
    >
      <Card
        border
        radius="full"
        tone="inherit"
        flex="none"
        className="preview-bar-market"
        style={PILL_STYLE}
      >
        {/* The perspective pill's layout: a 27px round avatar (the flag), the label (its width
            springs between markets), then the chevron. */}
        <span className="preview-bar-avatar" aria-hidden>
          {marketEmoji(shown)}
        </span>
        <AnimatedTextWidth text={marketCode(shown)}>
          <Box padding={2} style={{userSelect: 'none', overflow: 'hidden'}}>
            <Text size={1} weight="medium" as="div">
              {marketCode(shown)}
            </Text>
          </Box>
        </AnimatedTextWidth>
        {menuButton}
      </Card>
      {/* The page's language: plain, muted text, so the picker stays the one control. */}
      <StudioTooltip content={`Language: ${shown.title}`}>
        <Box
          flex="none"
          padding={2}
          role="status"
          aria-label={`Language: ${shown.title}`}
          className="preview-bar-language"
          style={{userSelect: 'none'}}
        >
          <Flex align="center" gap={2}>
            <Text size={1} muted>
              <TranslateIcon />
            </Text>
            <Text size={1} muted weight="medium">
              {languageCode(shown)}
            </Text>
          </Flex>
        </Box>
      </StudioTooltip>
    </Flex>
  )
}
