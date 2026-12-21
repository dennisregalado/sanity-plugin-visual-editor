import {evaluate, parse} from 'groq-js'
import {describe, expect, test, vi} from 'vitest'

import {
  barLanguages,
  countryFlag,
  flagCountry,
  languageOfPath,
  swapLanguagePrefix,
} from '../src/core/languages'
import {RELEASES_QUERY} from '../src/core/perspective'
import {MARKET_SEARCH_THRESHOLD, marketMatches} from '../src/bar/LanguageMenu'
import {createPreviewBar, type PreviewClient, type PreviewContext} from '../src/server'

const localization = {
  defaultLanguage: 'en',
  languages: [
    {id: 'en', title: 'English'},
    {id: 'fr', title: 'Français', icon: '🇫🇷'},
    {id: 'pt-br', title: 'Português', country: 'br'},
  ],
  group: 'coalesce(i18n.source._ref, _id)',
}

const languages = barLanguages(localization)!

describe('barLanguages', () => {
  test('works out each prefix, the default language without one', () => {
    expect(languages).toEqual([
      {id: 'en', title: 'English', prefix: ''},
      {id: 'fr', title: 'Français', icon: '🇫🇷', country: 'FR', prefix: '/fr'},
      {id: 'pt-br', title: 'Português', country: 'BR', prefix: '/pt-br'},
    ])
    expect(
      barLanguages({...localization, prefix: (language) => `${language}/shop/`})?.[1].prefix,
    ).toBe('/fr/shop')
  })

  test('no menu for one language or an unusable option', () => {
    expect(barLanguages(undefined)).toBeNull()
    expect(barLanguages({defaultLanguage: 'en', languages: [{id: 'en'}]})).toBeNull()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(barLanguages({defaultLanguage: '', languages: localization.languages})).toBeNull()
    expect(barLanguages({...localization, field: 'a.b'})).toBeNull()
    warn.mockRestore()
  })

  test('adds the default language when the list leaves it out', () => {
    expect(barLanguages({defaultLanguage: 'en', languages: [{id: 'fr'}]})).toEqual([
      {id: 'en', title: 'EN', prefix: ''},
      {id: 'fr', title: 'FR', prefix: '/fr'},
    ])
  })
})

describe('markets by country', () => {
  test('reads the country of a flag emoji, and back', () => {
    expect(flagCountry('🇺🇸')).toBe('US')
    expect(flagCountry(' 🇫🇷 ')).toBe('FR')
    expect(flagCountry('🌐')).toBeUndefined()
    expect(flagCountry('FR')).toBeUndefined()
    expect(flagCountry(undefined)).toBeUndefined()
    expect(countryFlag('fr')).toBe('🇫🇷')
  })

  test('an explicit country wins over the flag; an invalid one is ignored', () => {
    const [, fr, de] = barLanguages({
      defaultLanguage: 'en',
      languages: [
        {id: 'en'},
        {id: 'fr', icon: '🇫🇷', country: 'ca'},
        {id: 'de', icon: '🇩🇪', country: 'Germany'},
      ],
    })!
    expect(fr.country).toBe('CA')
    expect(de.country).toBe('DE')
  })
})

describe('paths', () => {
  test('a path is in the language of its prefix, else the default language', () => {
    expect(languageOfPath('/fr/a-propos', languages)?.id).toBe('fr')
    expect(languageOfPath('/FR', languages)?.id).toBe('fr')
    expect(languageOfPath('/pt-br?x=1', languages)?.id).toBe('pt-br')
    expect(languageOfPath('/france', languages)?.id).toBe('en')
    expect(languageOfPath('/', languages)?.id).toBe('en')
  })

  test('swaps the prefix, keeping the query', () => {
    const [en, fr, pt] = languages
    expect(swapLanguagePrefix('/', en, fr)).toBe('/fr')
    expect(swapLanguagePrefix('/fr', fr, en)).toBe('/')
    expect(swapLanguagePrefix('/fr/projects/x?y=1', fr, pt)).toBe('/pt-br/projects/x?y=1')
    expect(swapLanguagePrefix('/about#team', en, fr)).toBe('/fr/about#team')
  })
})

describe('the language endpoint', () => {
  const dataset = [
    {_id: 'about', _type: 'page', language: 'en', slug: {current: 'about'}},
    {
      _id: 'about-fr',
      _type: 'page',
      language: 'fr',
      slug: {current: 'a-propos'},
      i18n: {source: {_ref: 'about'}},
    },
    {_id: 'contact', _type: 'page', language: 'en', slug: {current: 'contact'}},
  ]
  const client: PreviewClient = {
    withConfig: () => client,
    fetch: async (query: string, params?: Record<string, unknown>) =>
      query === RELEASES_QUERY ? [] : (await evaluate(parse(query), {dataset, params})).get(),
  }
  const prefix = `select(language == "en" => "", language + "/")`
  const bar = createPreviewBar({
    brand: {title: 'Acme'},
    localization,
    pageDocuments: [
      {
        route: ['/:slug', '/:language/:slug'],
        filter: '_type == "page" && slug.current == $slug && language == coalesce($language, "en")',
      },
    ],
    search: {
      types: [
        {
          type: 'page',
          title: 'Page',
          fields: {title: 'title', slug: `"/" + ${prefix} + slug.current`},
          href: (path) => path,
        },
      ],
    },
  })
  const context = (path: string, previewEnabled = true): PreviewContext => ({
    request: new Request(`https://shop.example/__visual-editor/language${path}`),
    previewEnabled,
    client,
    perspective: 'drafts',
  })
  const get = async (query: string) => (await bar.language(context(query))).json()

  test('lists the languages, in preview only', async () => {
    expect(await get('')).toEqual({languages})
    expect((await bar.language(context('', false))).status).toBe(404)
    const data = await bar.loadBar(context(''))
    expect(data?.languages).toEqual(languages)
  })

  test("opens the page's translation at its own URL", async () => {
    expect(await get('?path=/about&language=fr')).toEqual({href: '/fr/a-propos', translated: true})
    expect(await get('?path=/fr/a-propos&language=en')).toEqual({href: '/about', translated: true})
  })

  test('falls back to the same path under the prefix', async () => {
    expect(await get('?path=/contact&language=fr')).toEqual({
      href: '/fr/contact',
      translated: false,
    })
    expect(await get('?path=/&language=fr')).toEqual({href: '/fr', translated: false})
  })

  test('refuses an unknown language and an off-site path', async () => {
    expect((await bar.language(context('?path=/about&language=de'))).status).toBe(400)
    expect((await bar.language(context('?path=//evil.example&language=fr'))).status).toBe(400)
  })

  test('without localization, no languages and no endpoint', async () => {
    const plain = createPreviewBar({brand: {title: 'Acme'}})
    expect((await plain.loadBar(context('')))?.languages).toBeNull()
    expect((await plain.language(context(''))).status).toBe(404)
  })
})

describe('market search', () => {
  const brazil = {id: 'pt-br', title: 'Portuguese', icon: '🇧🇷', country: 'BR', prefix: '/pt-br'}
  const world = {id: 'eo', title: 'Esperanto', prefix: '/eo'}

  test('shows past three markets', () => {
    expect(MARKET_SEARCH_THRESHOLD).toBe(3)
  })

  test("matches a country's name or code, or a language's name or code, ignoring case", () => {
    for (const query of ['braz', 'BR', 'portug', 'pt-', '  Brazil ', '']) {
      expect(marketMatches(brazil, query)).toBe(true)
    }
    expect(marketMatches(brazil, 'france')).toBe(false)
    expect(marketMatches(world, 'esper')).toBe(true)
    expect(marketMatches(world, 'br')).toBe(false)
  })
})
