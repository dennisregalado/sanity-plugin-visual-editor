/**
 * The site bar's menu on a phone: the page's market over the bar's actions, with the market list
 * and sharing as screens of their own. Drawn with the Studio's parts: Sanity UI's `Dialog`, at the
 * bottom of the window (above a bottom bar, which stays in view), and the Studio's menu items.
 */
import ArrowLeftIcon from '@sanity/icons/ArrowLeft'
import ChevronRightIcon from '@sanity/icons/ChevronRight'
import EyeClosedIcon from '@sanity/icons/EyeClosed'
import LeaveIcon from '@sanity/icons/Leave'
import SearchIcon from '@sanity/icons/Search'
import ShareIcon from '@sanity/icons/Share'
import {Box, Button, Dialog, Flex, Text, TextInput} from '@sanity/ui'
import {Menu, MenuDivider} from '@sanity/ui/menu'
import {type ReactNode, useContext, useEffect, useRef, useState} from 'react'
import type {PreviewBarLanguage} from '../core/languages'
import {PREVIEW_BAR_HEIGHT} from '../core/protocol'
import {BarPositionContext} from './context'
import {
  languageCode,
  MARKET_SEARCH_THRESHOLD,
  marketEmoji,
  marketMatches,
  marketName,
} from './LanguageMenu'
import {StudioMenuItem} from './StudioMenuItem'

export const PREVIEW_SHEET_CSS = `
/* Sanity UI centres a dialog in the window; on a phone this one sits by the bar, clear of it. */
.preview-sheet.preview-sheet { align-items: flex-end; }
.preview-sheet[data-bar="bottom"] { bottom: ${PREVIEW_BAR_HEIGHT}px; }
.preview-sheet[data-bar="top"] { top: ${PREVIEW_BAR_HEIGHT}px; }
.preview-sheet > [data-ui="DialogCard"] { height: auto; max-height: min(100%, 560px); }
/* The bar keeps its colours, but a tap on it only closes the dialog. */
.preview-sheet-bar { position: fixed; left: 0; right: 0; height: ${PREVIEW_BAR_HEIGHT}px; z-index: 2000; }
`

type Screen = 'main' | 'markets' | 'share'

const TITLES: Record<Screen, string> = {
  main: 'Preview',
  markets: 'Change market',
  share: 'Share preview',
}

function MarketCode({language, opens}: {language: PreviewBarLanguage; opens?: boolean}) {
  return (
    <Flex align="center" gap={2}>
      <Text size={1} muted>
        {languageCode(language)}
      </Text>
      {opens && chevron}
    </Flex>
  )
}

/** The mark of a menu item that opens more, as on Sanity UI's `MenuGroup`. */
const chevron = (
  <Text size={1}>
    <ChevronRightIcon />
  </Text>
)

export function PreviewSheet({
  markets,
  share,
  exiting,
  onExit,
  onHide,
  onClose,
}: {
  /** The site's markets, the page's own, and switching; `null` for a site without `localization`. */
  markets: {
    languages: PreviewBarLanguage[]
    shown: PreviewBarLanguage
    select: (language: PreviewBarLanguage) => void
  } | null
  /** The share screen, when this visitor can share. */
  share: ReactNode | null
  exiting: boolean
  onExit: () => void
  onHide: () => void
  onClose: () => void
}) {
  const position = useContext(BarPositionContext)
  const [screen, setScreen] = useState<Screen>('main')
  const [filter, setFilter] = useState('')
  const content = useRef<HTMLDivElement>(null)

  // Focus goes back to what opened the dialog, and stays inside it when the screen changes.
  useEffect(() => {
    const opener = document.activeElement
    return () => {
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])
  function show(next: Screen) {
    content.current?.focus({preventScroll: true})
    setFilter('')
    setScreen(next)
  }

  const visible = markets?.languages.filter((language) => marketMatches(language, filter)) ?? []

  const header =
    screen === 'main' ? (
      TITLES.main
    ) : (
      <Flex align="center" gap={3}>
        {/* Pulled out of the header's text line, so the title keeps its height. */}
        <Box flex="none" style={{margin: -8}}>
          <Button
            mode="bleed"
            padding={2}
            icon={ArrowLeftIcon}
            aria-label="Back"
            onClick={() => show('main')}
          />
        </Box>
        <span>{TITLES[screen]}</span>
      </Flex>
    )

  return (
    <>
      <div className="preview-sheet-bar" style={{[position]: 0}} onClick={onClose} />
      <Dialog
        id="preview-bar-sheet"
        className="preview-sheet"
        data-bar={position}
        header={header}
        width={1}
        animate
        zOffset={2000}
        contentRef={content}
        onClose={onClose}
        onClickOutside={onClose}
      >
        {screen === 'main' && (
          <Menu padding={1} shouldFocus={null}>
            {markets && (
              <StudioMenuItem
                emoji={marketEmoji(markets.shown)}
                text={marketName(markets.shown)}
                after={<MarketCode language={markets.shown} opens />}
                onClick={() => show('markets')}
              />
            )}
            {markets && <MenuDivider />}
            {share && (
              <StudioMenuItem
                icon={ShareIcon}
                text="Share preview"
                after={chevron}
                onClick={() => show('share')}
              />
            )}
            <StudioMenuItem icon={EyeClosedIcon} text="Hide bar" onClick={onHide} />
            <StudioMenuItem
              icon={LeaveIcon}
              text="Exit preview"
              disabled={exiting}
              onClick={onExit}
            />
          </Menu>
        )}

        {screen === 'markets' && markets && (
          <>
            {markets.languages.length > MARKET_SEARCH_THRESHOLD && (
              <Box
                padding={2}
                paddingTop={1}
                style={{borderBottom: '1px solid var(--card-border-color)'}}
              >
                <TextInput
                  fontSize={1}
                  radius={2}
                  icon={SearchIcon}
                  placeholder="Find a market"
                  aria-label="Find a market"
                  value={filter}
                  onChange={(event) => setFilter(event.currentTarget.value)}
                />
              </Box>
            )}
            {visible.length > 0 ? (
              <Menu padding={1} shouldFocus={null}>
                {visible.map((language) => (
                  <StudioMenuItem
                    key={language.id}
                    emoji={marketEmoji(language)}
                    text={marketName(language)}
                    after={<MarketCode language={language} />}
                    selected={language.id === markets.shown.id}
                    onClick={() => {
                      markets.select(language)
                      onClose()
                    }}
                  />
                ))}
              </Menu>
            ) : (
              <Box padding={4}>
                <Text size={1} muted>
                  No markets match
                </Text>
              </Box>
            )}
          </>
        )}

        {screen === 'share' && share}
      </Dialog>
    </>
  )
}
