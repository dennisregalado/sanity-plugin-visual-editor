/**
 * The bar's language menu, as in Shopify's theme editor: the page's language, and the site's
 * other languages to open the same page in. Shown only for a site with `localization`.
 */
import ChevronDownIcon from '@sanity/icons/ChevronDown'
import TranslateIcon from '@sanity/icons/Translate'
import {Button} from '@sanity/ui'
import {Menu, MenuButton} from '@sanity/ui/menu'
import {type ComponentType, useEffect, useState} from 'react'
import {languageOfPath, type PreviewBarLanguage, swapLanguagePrefix} from '../core/languages'
import {useBarPlacement} from './context'
import {StudioMenuItem} from './StudioMenuItem'
import {StudioTooltip} from './StudioTooltip'

const iconComponents = new Map<string, ComponentType>()

/** A language's emoji or short text, drawn where the menu's icons go. */
function languageIcon(language: PreviewBarLanguage): ComponentType {
  const {icon} = language
  if (!icon) return TranslateIcon
  let component = iconComponents.get(icon)
  if (!component) {
    component = function LanguageIcon() {
      return (
        <span
          aria-hidden
          style={{fontSize: '0.75em', lineHeight: 1, width: '1em', textAlign: 'center'}}
        >
          {icon}
        </span>
      )
    }
    iconComponents.set(icon, component)
  }
  return component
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

export function LanguageMenu({
  basePath,
  languages,
  path,
  compact = false,
  onNavigate,
  onOpenChange,
  onHoverChange,
}: {
  basePath: string
  languages: PreviewBarLanguage[]
  path: string | null
  /** Just the language's code, for a narrow bar. */
  compact?: boolean
  onNavigate: (href: string) => void
  onOpenChange: (open: boolean) => void
  onHoverChange: (hovered: boolean) => void
}) {
  const place = useBarPlacement()
  const [open, setOpen] = useState(false)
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
    <span
      style={{display: 'flex'}}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      onFocus={() => onHoverChange(true)}
      onBlur={() => onHoverChange(false)}
    >
      <StudioTooltip content="Language" disabled={open}>
        {/* A span around `MenuButton`, which clones its `button` element to attach its ref. */}
        <span style={{display: 'flex'}}>
          <MenuButton
            id="preview-bar-language"
            onOpen={() => {
              setOpen(true)
              onOpenChange(true)
            }}
            onClose={() => {
              setOpen(false)
              onOpenChange(false)
            }}
            popover={{
              animate: true,
              placement: place('top'),
              fallbackPlacements: [place('top-start'), place('top-end')],
              portal: true,
              tone: 'default',
              zOffset: 3000,
            }}
            button={
              <Button
                mode="bleed"
                padding={2}
                icon={languageIcon(shown)}
                iconRight={compact ? undefined : ChevronDownIcon}
                text={compact ? shown.id.toUpperCase() : shown.title}
                selected={open}
                aria-label={`Language: ${shown.title}`}
              />
            }
            menu={
              <Menu padding={1}>
                {languages.map((language) => (
                  <StudioMenuItem
                    key={language.id}
                    icon={languageIcon(language)}
                    text={language.title}
                    selected={language.id === current.id}
                    onClick={() => void select(language)}
                  />
                ))}
              </Menu>
            }
          />
        </span>
      </StudioTooltip>
    </span>
  )
}
