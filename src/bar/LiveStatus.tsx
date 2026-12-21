// The bar's own word on live updates. The bar's frame is only as tall as the bar, so a toast (bottom
// right of the frame) is clipped: instead, while the preview hub can't be reached the bar itself
// turns `critical`, shows an error icon, and runs the toast's loading bar along its outer edge,
// looping while it retries. Screen readers hear "paused" and "restored" from a status region.
import ErrorOutlineIcon from '@sanity/icons/ErrorOutline'
import {Text, usePrefersReducedMotion, useTheme_v2} from '@sanity/ui'
import {motion} from 'motion/react'
import {useContext, useEffect, useRef, useState} from 'react'
import {BarPositionContext} from './context'
import {getBarHost, overflowWhileHovered, type SetOverflow} from './shell'
import {StudioTooltip} from './StudioTooltip'

export type LiveStatus = 'connected' | 'polling' | 'offline'

/**
 * One loop of the reconnecting bar: the offline toast's lifetime (it was pushed with
 * `duration: 10_000`), so each loop is that toast's loading bar run again.
 */
const RECONNECT_LOOP_MS = 10_000
/** `@sanity/ui` toast's `visualDuration`: the bar waits this long before it fills (0 when reduced). */
const TOAST_VISUAL_DURATION_S = 0.26
const RESTORED_ANNOUNCEMENT_MS = 2_500

export const OFFLINE_MESSAGE = "Live updates paused. Can't reach the preview hub. Reconnecting…"

export const LIVE_STATUS_CSS = `
.preview-bar-card { position: relative; }
.preview-bar-reconnect { position: absolute; left: 0; right: 0; height: 2px; transform-origin: 0%; pointer-events: none; }
/* On the bar's 1px border, not inside it: flush with the edge, as the toast's strip is. */
.preview-bar-reconnect[data-edge="bottom"] { bottom: -1px; }
.preview-bar-reconnect[data-edge="top"] { top: -1px; }
.preview-bar-visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
`

/** The live transport's status, as the host reports it (`null` until it does). */
export function useLiveStatus() {
  const [status, setStatus] = useState<LiveStatus | null>(null)
  useEffect(() => {
    return getBarHost().subscribe((message) => {
      if (message.type === 'sanity-visual-editor:live-status') setStatus(message.status)
    })
  }, [])
  return status
}

/**
 * The polite announcement: "paused" while offline, "restored" for a moment after. Polling still
 * delivers live updates (and is all Vite dev has), so only an outage is news.
 */
function useAnnouncement(status: LiveStatus | null) {
  const [restored, setRestored] = useState(false)
  const previous = useRef<LiveStatus | null>(null)
  useEffect(() => {
    const prior = previous.current
    previous.current = status
    if (prior !== 'offline' || status === 'offline') return
    setRestored(true)
    const timer = setTimeout(() => setRestored(false), RESTORED_ANNOUNCEMENT_MS)
    return () => clearTimeout(timer)
  }, [status])
  if (status === 'offline') return OFFLINE_MESSAGE
  return restored ? 'Live updates restored' : ''
}

/**
 * The toast's loading bar (`LoadingBarProgress` in `@sanity/ui/toast`): a 2px strip filled with
 * the tone's button colour, `scaleX` 0 → 1 from the left, `ease: 'linear'` over the toast's duration
 * after its `visualDuration` delay. Here it repeats, delay included, while the bar retries. Along
 * the bar's outer edge, away from the page.
 */
export function ReconnectProgress() {
  const position = useContext(BarPositionContext)
  const {color} = useTheme_v2()
  // As in the toast, reduced motion drops only the delay: the fill is a slow linear progress.
  const delay = usePrefersReducedMotion() ? 0 : TOAST_VISUAL_DURATION_S
  return (
    <motion.div
      aria-hidden
      data-ui="ReconnectProgress"
      className="preview-bar-reconnect"
      data-edge={position === 'top' ? 'bottom' : 'top'}
      style={{backgroundColor: color.button.default.critical.enabled.bg}}
      initial={{scaleX: 0}}
      animate={{scaleX: 1}}
      transition={{
        delay,
        duration: RECONNECT_LOOP_MS / 1000,
        ease: 'linear',
        repeat: Infinity,
        repeatDelay: delay,
      }}
    />
  )
}

/** The error icon, with the reason in its tooltip. */
export function LiveStatusIcon({setOverflow}: {setOverflow: SetOverflow}) {
  return (
    <span
      style={{display: 'flex'}}
      data-ui="LiveStatusIcon"
      {...overflowWhileHovered('live-status', setOverflow)}
    >
      <StudioTooltip content={OFFLINE_MESSAGE}>
        <span tabIndex={0} aria-label={OFFLINE_MESSAGE} style={{display: 'flex', padding: 7}}>
          <Text size={1}>
            <ErrorOutlineIcon />
          </Text>
        </span>
      </StudioTooltip>
    </span>
  )
}

/** The status region screen readers follow. Always rendered, so the first message is heard. */
export function LiveStatusAnnouncer({status}: {status: LiveStatus | null}) {
  const message = useAnnouncement(status)
  return (
    <div role="status" className="preview-bar-visually-hidden">
      {message}
    </div>
  )
}
