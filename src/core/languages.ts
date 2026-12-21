/**
 * Sites in several languages (sanity-plugin-markets, document-internationalization): one page per
 * language, the default language at the root and the others under a prefix (`/fr/…`). The bar's
 * language menu opens the same page in another language. No React and no client: used by the
 * server and the bar alike.
 */

/**
 * The `localization` option: the same shape `marketsLocalization(config)` from
 * `sanity-plugin-markets/core` returns, so one object configures every plugin.
 */
export type PreviewBarLocalization = {
  /** The language served without a prefix: `'en'`. */
  defaultLanguage: string
  /** The field that holds a document's language. Default `language`. */
  field?: string
  /** A language's path prefix. Default `/<language>`. */
  prefix?: (language: string) => string
  /**
   * Every language, the default included, in the menu's order. The bar's picker lists them as
   * markets, Shopify-style: by country (`country`, else the country of an `icon` flag emoji,
   * `🇫🇷` → `FR`), with the language as a badge beside it.
   */
  languages: readonly {id: string; title?: string; icon?: string; country?: string}[]
  /**
   * A GROQ expression that is the same for a document and its translations:
   * `coalesce(i18n.source._ref, _id)` for Markets. With it, switching language opens the page's
   * translation at its own URL (`/about` → `/fr/a-propos`); without it, the same path under the
   * other prefix (`/fr/about`).
   */
  group?: string
}

/** A language as the bar receives it: serializable, the prefix already worked out. */
export type PreviewBarLanguage = {
  id: string
  title: string
  /** An emoji or short text shown before the title, such as a flag. */
  icon?: string
  /** The market's country, an ISO 3166 code (`FR`): given, or read from a flag `icon`. */
  country?: string
  /** The path prefix, `/fr`; empty for the default language. */
  prefix: string
}

const FIELD_PATTERN = /^[A-Za-z_]\w*$/

const REGIONAL_INDICATOR_A = 0x1f1e6

/** The country of a flag emoji, `🇫🇷` → `FR`; `undefined` for anything else. */
export function flagCountry(icon: string | undefined): string | undefined {
  if (!icon) return undefined
  const points = [...icon.trim()].map((char) => char.codePointAt(0) ?? 0)
  if (points.length !== 2) return undefined
  const letters = points.map((point) => point - REGIONAL_INDICATOR_A)
  if (letters.some((letter) => letter < 0 || letter > 25)) return undefined
  return String.fromCharCode(...letters.map((letter) => 65 + letter))
}

/** The flag emoji of a country code, `FR` → `🇫🇷`. */
export function countryFlag(country: string): string {
  return String.fromCodePoint(
    ...country
      .toUpperCase()
      .split('')
      .map((char) => REGIONAL_INDICATOR_A + char.charCodeAt(0) - 65),
  )
}

/** A prefix normalized to `/fr` (or `/fr/ca`); empty for none. */
function normalizePrefix(prefix: string) {
  const segments = prefix.split('/').filter(Boolean)
  return segments.length ? `/${segments.join('/')}` : ''
}

/**
 * The option's languages for the bar, the default language's prefix empty. `null` (with a
 * warning) when the option can't be used, and for fewer than two languages: no menu.
 */
export function barLanguages(
  localization: PreviewBarLocalization | undefined,
): PreviewBarLanguage[] | null {
  if (!localization) return null
  const {defaultLanguage} = localization
  if (typeof defaultLanguage !== 'string' || !defaultLanguage) {
    console.warn('sanity-visual-editor: `localization.defaultLanguage` must be a language id')
    return null
  }
  const field = localization.field ?? 'language'
  if (!FIELD_PATTERN.test(field)) {
    console.warn(`sanity-visual-editor: \`localization.field\` must be a field name: ${field}`)
    return null
  }
  const prefix = localization.prefix ?? ((language: string) => `/${language}`)
  const seen = new Set<string>()
  const languages: PreviewBarLanguage[] = []
  for (const language of localization.languages ?? []) {
    if (!language?.id || seen.has(language.id)) continue
    seen.add(language.id)
    const country = /^[a-z]{2}$/i.test(language.country ?? '')
      ? language.country!.toUpperCase()
      : flagCountry(language.icon)
    languages.push({
      id: language.id,
      title: language.title || language.id.toUpperCase(),
      ...(language.icon ? {icon: language.icon} : {}),
      ...(country ? {country} : {}),
      prefix: language.id === defaultLanguage ? '' : normalizePrefix(prefix(language.id)),
    })
  }
  if (!seen.has(defaultLanguage)) {
    languages.unshift({id: defaultLanguage, title: defaultLanguage.toUpperCase(), prefix: ''})
  }
  return languages.length > 1 ? languages : null
}

/** Splits `?query` and `#hash` off a path. */
function splitPath(path: string) {
  const index = path.search(/[?#]/)
  return index === -1
    ? {pathname: path, rest: ''}
    : {pathname: path.slice(0, index), rest: path.slice(index)}
}

/**
 * The language a page is in, by its path's prefix (the longest that matches), else the default
 * language (the one without a prefix).
 */
export function languageOfPath(
  path: string,
  languages: readonly PreviewBarLanguage[],
): PreviewBarLanguage | undefined {
  const {pathname} = splitPath(path)
  const lower = pathname.toLowerCase()
  let match: PreviewBarLanguage | undefined
  for (const language of languages) {
    const prefix = language.prefix.toLowerCase()
    if (!prefix) continue
    if (lower !== prefix && !lower.startsWith(`${prefix}/`)) continue
    if (!match || prefix.length > match.prefix.length) match = language
  }
  return match ?? languages.find((language) => !language.prefix)
}

/** The same path under another language's prefix: `/fr/about` → `/about`, `/` → `/fr`. */
export function swapLanguagePrefix(
  path: string,
  from: PreviewBarLanguage | undefined,
  to: PreviewBarLanguage,
): string {
  const {pathname, rest} = splitPath(path || '/')
  const bare = from?.prefix ? pathname.slice(from.prefix.length) || '/' : pathname || '/'
  if (!to.prefix) return `${bare}${rest}`
  return `${bare === '/' ? to.prefix : `${to.prefix}${bare}`}${rest}`
}
