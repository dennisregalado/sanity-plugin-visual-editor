/**
 * The bar's market picker and language badge, as in Shopify's theme editor: a pill with the
 * page's market (its country's flag and code) that opens the site's other markets, and beside it
 * the language the page is in. Drawn like the perspective switcher, from `@sanity/ui`. Flags are
 * emoji, so nothing is loaded for them. Shown only for a site with `localization`.
 */
import ChevronDownIcon from '@sanity/icons/ChevronDown'
import TranslateIcon from '@sanity/icons/Translate'
import {Box, Button, Card, Flex, Text} from '@sanity/ui'
import {Menu, MenuButton, MenuItem} from '@sanity/ui/menu'
import {type CSSProperties, useEffect, useState} from 'react'
import {
  countryFlag,
  languageOfPath,
  type PreviewBarLanguage,
  swapLanguagePrefix,
} from '../core/languages'
import {useBarPlacement} from './context'
import {StudioTooltip} from './StudioTooltip'

/** The emoji for a market without a flag. */
const DEFAULT_MARKET_EMOJI = '🌐'

/** A market's emoji: its `icon`, else its country's flag, else a globe. */
function marketEmoji(language: PreviewBarLanguage) {
  if (language.icon) return language.icon
  return language.country ? countryFlag(language.country) : DEFAULT_MARKET_EMOJI
}

/** A market's short label: its country code, else its language's. */
function marketCode(language: PreviewBarLanguage) {
  return language.country ?? language.id.toUpperCase()
}

let regionNames: Intl.DisplayNames | null | undefined

/** A market's name in the menu: its country's English name, else its language's title. */
function marketName(language: PreviewBarLanguage) {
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

/** A language's code as the badge shows it: `EN`, `PT-BR`. */
function languageCode(language: PreviewBarLanguage) {
  return language.id.toUpperCase()
}

/** An emoji in a size-1 text row, the width of an icon. */
function Emoji({children}: {children: string}) {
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

/** The perspective switcher's pill: a bordered round card, 2px padding and gap, -3px margin. */
const PILL_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  padding: 2,
  margin: '-3px 0',
}

export function LanguageMenu({
  basePath,
  languages,
  path,
  onNavigate,
  onOpenChange,
  onHoverChange,
}: {
  basePath: string
  languages: PreviewBarLanguage[]
  path: string | null
  onNavigate: (href: string) => void
  onOpenChange: (open: boolean) => void
  onHoverChange: (hovered: boolean) => void
}) {
  const place = useBarPlacement()
  const [pending, setPending] = useState<string | null>(null)
  const current = languageOfPath(path ?? '/', languages) ?? languages[0]
  // The page changed: the switch is done
  useEffect(() => setPending(null), [path])

  async function select(language: PreviewBarLanguage) {
    if (language.id === current.id || path === null) return
    setPending(language.id)
    onNavigate(await pathInLanguage(basePath, path, language, languages))
  }

  const shown = languages.find((language) => language.id === pending) ?? current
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
        <Box padding={2} style={{userSelect: 'none'}}>
          <Flex align="center" gap={2}>
            <Emoji>{marketEmoji(shown)}</Emoji>
            <Text size={1} weight="medium">
              {marketCode(shown)}
            </Text>
          </Flex>
        </Box>
        <MenuButton
          id="preview-bar-market"
          onOpen={() => onOpenChange(true)}
          onClose={() => onOpenChange(false)}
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
            <Button
              mode="bleed"
              padding={2}
              radius="full"
              iconRight={ChevronDownIcon}
              aria-label={`Market: ${marketName(shown)}`}
            />
          }
          menu={
            <Menu padding={1} style={{minWidth: 220}}>
              {languages.map((language) => (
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
              ))}
            </Menu>
          }
        />
      </Card>
      {/* The page's language: a badge, like the perspective switcher's read-only pill. */}
      <StudioTooltip content={`Language: ${shown.title}`}>
        <Card
          border
          radius="full"
          tone="inherit"
          flex="none"
          role="status"
          aria-label={`Language: ${shown.title}`}
          className="preview-bar-language"
          style={PILL_STYLE}
        >
          <Box padding={2} style={{userSelect: 'none'}}>
            <Flex align="center" gap={2}>
              <Text size={1}>
                <TranslateIcon />
              </Text>
              <Text size={1} weight="medium">
                {languageCode(shown)}
              </Text>
            </Flex>
          </Box>
        </Card>
      </StudioTooltip>
    </Flex>
  )
}
