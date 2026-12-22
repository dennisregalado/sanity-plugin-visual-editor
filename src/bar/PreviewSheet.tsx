/**
 * The site bar's sheet on a phone, after Shopify's preview bar: "View as" (the page's market and
 * language) over the bar's actions, with the market list and sharing as screens of their own. It
 * rises from the bottom of the window (above a bottom bar, which stays in view) over a dimmed page.
 */
import CheckmarkIcon from '@sanity/icons/Checkmark'
import ChevronLeftIcon from '@sanity/icons/ChevronLeft'
import ChevronRightIcon from '@sanity/icons/ChevronRight'
import CloseIcon from '@sanity/icons/Close'
import EyeClosedIcon from '@sanity/icons/EyeClosed'
import LeaveIcon from '@sanity/icons/Leave'
import SearchIcon from '@sanity/icons/Search'
import ShareIcon from '@sanity/icons/Share'
import TranslateIcon from '@sanity/icons/Translate'
import {Box, Button, Card, Flex, Layer, Text, TextInput} from '@sanity/ui'
import {
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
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

export const PREVIEW_SHEET_CSS = `
.preview-sheet-scrim { position: fixed; inset: 0; z-index: 2000; background: rgba(0, 0, 0, 0.5); animation: preview-sheet-fade 0.2s ease-out; }
.preview-sheet { position: fixed; left: 0; right: 0; z-index: 2001; display: flex; flex-direction: column; max-height: min(75%, 560px); overflow: hidden; border-radius: 12px 12px 0 0; outline: none; animation: preview-sheet-rise 0.25s cubic-bezier(0.2, 0.8, 0.2, 1); }
.preview-sheet-header { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; flex: none; padding: 12px; }
.preview-sheet-header > :last-child { justify-self: end; }
.preview-sheet-header > :first-child { justify-self: start; }
.preview-sheet-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 12px; }
.preview-sheet-icon { display: flex; align-items: center; justify-content: center; width: 25px; height: 25px; flex: none; font-size: 25px; color: var(--card-icon-color); }
@keyframes preview-sheet-fade { from { opacity: 0; } }
@keyframes preview-sheet-rise { from { transform: translateY(100%); } }
@media (prefers-reduced-motion: reduce) { .preview-sheet, .preview-sheet-scrim { animation: none; } }
`

type Screen = 'main' | 'markets' | 'share'

const TITLES: Record<Screen, string> = {
  main: 'View as',
  markets: 'Change market',
  share: 'Share preview',
}

/** A row's icon box: a flag or an icon, at one width so the labels line up. */
function RowIcon({children}: {children: ReactNode}) {
  return (
    <span className="preview-sheet-icon" aria-hidden>
      {children}
    </span>
  )
}

function Flag({language}: {language: PreviewBarLanguage}) {
  return <span style={{fontSize: 18, lineHeight: 1}}>{marketEmoji(language)}</span>
}

function RowContent({icon, text, end}: {icon: ReactNode; text: string; end?: ReactNode}) {
  return (
    <Flex align="center" gap={3}>
      <RowIcon>{icon}</RowIcon>
      <Box flex={1} style={{minWidth: 0}}>
        <Text size={2} weight="medium" textOverflow="ellipsis">
          {text}
        </Text>
      </Box>
      {end}
    </Flex>
  )
}

function Row({
  onClick,
  disabled,
  current,
  ...content
}: {
  icon: ReactNode
  text: string
  end?: ReactNode
  onClick: () => void
  disabled?: boolean
  current?: boolean
}) {
  return (
    <Button
      mode="bleed"
      width="fill"
      paddingX={2}
      paddingY={3}
      style={{textAlign: 'left'}}
      disabled={disabled}
      aria-current={current || undefined}
      onClick={onClick}
    >
      <RowContent {...content} />
    </Button>
  )
}

const chevron = (
  <Text size={2} muted>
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
  const sheet = useRef<HTMLDivElement>(null)

  // Focus moves into the sheet, and back to what opened it afterwards.
  useEffect(() => {
    const opener = document.activeElement
    return () => {
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])
  useLayoutEffect(() => sheet.current?.focus({preventScroll: true}), [screen])

  function back() {
    setFilter('')
    setScreen('main')
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      if (screen === 'main') onClose()
      else back()
      return
    }
    if (event.key !== 'Tab' || !sheet.current) return
    const items = [
      ...sheet.current.querySelectorAll<HTMLElement>('a[href], button, input, [tabindex="0"]'),
    ].filter((item) => !item.matches(':disabled') && item.offsetParent !== null)
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (event.shiftKey ? active === first || active === sheet.current : active === last) {
      event.preventDefault()
      ;(event.shiftKey ? last : first)?.focus()
    }
  }

  const title = screen === 'main' && !markets ? 'Preview' : TITLES[screen]
  const visible = markets?.languages.filter((language) => marketMatches(language, filter)) ?? []

  return (
    <>
      <div className="preview-sheet-scrim" onClick={onClose} />
      <Card
        ref={sheet}
        tone="default"
        className="preview-sheet"
        role="dialog"
        aria-modal
        aria-label={title}
        tabIndex={-1}
        // Above a bottom bar; under a top one, down to the window's edge.
        style={{bottom: position === 'bottom' ? PREVIEW_BAR_HEIGHT : 0}}
        onKeyDown={onKeyDown}
      >
        <div className="preview-sheet-header">
          {screen === 'main' ? (
            <span />
          ) : (
            <Button mode="bleed" padding={2} icon={ChevronLeftIcon} text="Back" onClick={back} />
          )}
          <Text size={2} weight="semibold" as="h2">
            {title}
          </Text>
          <Button mode="bleed" padding={2} icon={CloseIcon} aria-label="Close" onClick={onClose} />
        </div>

        {screen === 'markets' && markets && markets.languages.length > MARKET_SEARCH_THRESHOLD && (
          <Box paddingX={3} paddingBottom={2} flex="none">
            <TextInput
              // 16px: iOS zooms the page into any smaller field
              fontSize={[2]}
              style={{fontSize: 16}}
              radius={2}
              icon={SearchIcon}
              placeholder="Find a market"
              aria-label="Find a market"
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
          </Box>
        )}

        <div className="preview-sheet-body">
          {screen === 'main' && (
            <>
              {markets && (
                <>
                  <Row
                    icon={<Flag language={markets.shown} />}
                    text={marketName(markets.shown)}
                    end={chevron}
                    onClick={() => setScreen('markets')}
                  />
                  {/* Each market has one language, so this is a label. */}
                  <Box paddingX={2} paddingY={3}>
                    <RowContent icon={<TranslateIcon />} text={markets.shown.title} />
                  </Box>
                  <Box paddingX={2} paddingY={2}>
                    <div style={{borderTop: '1px solid var(--card-border-color)'}} />
                  </Box>
                  <Box paddingX={2} paddingTop={3} paddingBottom={2}>
                    <Text size={1} weight="semibold" muted as="h3">
                      Actions
                    </Text>
                  </Box>
                </>
              )}
              {share && (
                <Row
                  icon={<ShareIcon />}
                  text="Share preview"
                  end={chevron}
                  onClick={() => setScreen('share')}
                />
              )}
              <Row icon={<EyeClosedIcon />} text="Hide bar" onClick={onHide} />
              <Row icon={<LeaveIcon />} text="Exit preview" disabled={exiting} onClick={onExit} />
            </>
          )}

          {screen === 'markets' &&
            markets &&
            visible.map((language) => {
              const current = language.id === markets.shown.id
              return (
                <Row
                  key={language.id}
                  icon={<Flag language={language} />}
                  text={marketName(language)}
                  current={current}
                  end={
                    <Flex align="center" gap={3}>
                      {current && (
                        <Text size={2}>
                          <CheckmarkIcon />
                        </Text>
                      )}
                      <Text size={1} muted>
                        {languageCode(language)}
                      </Text>
                    </Flex>
                  }
                  onClick={() => {
                    markets.select(language)
                    onClose()
                  }}
                />
              )
            })}
          {screen === 'markets' && visible.length === 0 && (
            <Box padding={3}>
              <Text size={1} muted>
                No markets match
              </Text>
            </Box>
          )}

          {/* Sanity UI's Menu reads the layer it is in; outside a popover it has none. */}
          {screen === 'share' && <Layer>{share}</Layer>}
        </div>
      </Card>
    </>
  )
}
