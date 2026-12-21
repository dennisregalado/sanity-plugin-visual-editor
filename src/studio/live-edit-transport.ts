import type {SanityClient} from 'sanity'
import {createPreviewSecret} from '@sanity/preview-url-secret/create-secret'

/**
 * Carries unsaved edits from the Studio to the storefront's realtime preview hub: over a
 * WebSocket (`<endpoint>/socket`) when one is open, otherwise as POSTs to `<endpoint>` while the
 * socket opens (or reopens) in the background. Without a session, it creates a Sanity preview
 * secret with the editor's own login and trades it for a signed cookie limited to the live-edit
 * routes (`<endpoint>/session`).
 *
 * Each edit carries a `seq`; the hub keeps the highest per document and ignores older ones, so
 * edits that cross paths (a POST and the socket that opened after it) can't go back in time.
 */

/** A document as the form holds it. */
export type LiveEditDocument = {_id: string; _type: string; [field: string]: unknown}

/** At most one send per document this often (a frame) while typing; the last value always goes. */
const THROTTLE_MS = 16
/** After a socket fails to open even with a fresh session, edits use POSTs for this long. */
const SOCKET_RETRY_MS = 30_000
/** Keeps the socket open through proxies that close quiet connections. */
const PING_MS = 20_000
/**
 * A ping goes this long after an edit on the socket: the hub's `pong` confirms it had the edit
 * (it answers in order), and shows the socket is alive while the editor types.
 */
const CONFIRM_MS = 1_000
/**
 * A socket with no frame this long after a ping is half-open (the laptop slept, the network
 * changed) and may not report its close for minutes: give up on it, and POST meanwhile.
 */
const PONG_TIMEOUT_MS = 5_000
/** A socket that has not opened by then is given up on (edits go as POSTs meanwhile). */
const SOCKET_OPEN_TIMEOUT_MS = 5_000
/**
 * Edits the hub had not confirmed when their socket dropped are sent again (as POSTs, with a new
 * `seq`) if they are this recent. Older ones have been saved since, and the hub has them.
 */
const RESEND_MS = 15_000
/** When the storefront has no hub (`503`), or refuses a fresh session, edits pause this long. */
const PAUSE_MS = 30_000
/**
 * With no document form open this long (the editor left for a tool without one, or the Studio
 * kept the Visual Editor mounted behind another tool), the edit socket closes. The next form
 * opens it again.
 */
export const IDLE_CLOSE_MS = 60_000

/** An open edit socket. */
type EditSocket = {
  isOpen(): boolean
  send(document: LiveEditDocument): void
  /** Ping now: a dead socket is dropped within {@link PONG_TIMEOUT_MS}. */
  probe(): void
  /** Close it, on purpose: nothing is sent again. */
  close(): void
}

export function createLiveEditTransport(endpoint: string, studioPath: string, source: string) {
  // Starts from the clock rather than 0, so a reloaded Studio (or a second tab) isn't ignored
  // while the hub still holds an edit with a higher number from before.
  let seq = Date.now()
  let disabled = false
  let pausedUntil = 0
  let session: Promise<boolean> | null = null
  /** Whether a socket that would not open has started a session already (see `editSocket`). */
  let socketSession = false
  let socket: EditSocket | null = null
  let opening: Promise<EditSocket | null> | null = null
  let socketRetryAt = 0
  /** The Studio client and user from the latest call, to reconnect on wake. */
  let context: {client: SanityClient; userId: string | undefined} | null = null
  let listening = false
  /** Document forms open now (`retain`); none for {@link IDLE_CLOSE_MS} closes the socket. */
  let users = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const senders = new Map<
    string,
    {pending: LiveEditDocument | null; timer: ReturnType<typeof setTimeout> | null}
  >()

  const nextSeq = () => (seq = Math.max(seq + 1, Date.now()))
  const paused = () => disabled || Date.now() < pausedUntil

  function post(document: LiveEditDocument): Promise<Response> {
    return fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({document, seq: nextSeq()}),
    })
  }

  /** Trade a fresh preview secret for the live-edit cookie. Shared by concurrent callers. */
  function startSession(client: SanityClient, userId: string | undefined): Promise<boolean> {
    session ??= (async () => {
      try {
        const {secret} = await createPreviewSecret(
          client,
          source,
          `${location.origin}${studioPath}`,
          userId,
        )
        const url = `${endpoint}/session?sanity-preview-secret=${encodeURIComponent(secret)}`
        // A JSON body keeps SvelteKit's CSRF check (which refuses form-like POSTs) out of the way.
        const response = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {'content-type': 'application/json'},
          body: '{}',
        })
        return response.ok
      } catch {
        return false
      } finally {
        // Let a later 401 (an expired cookie) start a new session.
        setTimeout(() => (session = null), 5_000)
      }
    })()
    return session
  }

  /** Open the edit socket; `null` if it closes first (no session cookie, or no hub). */
  function openSocket(): Promise<EditSocket | null> {
    return new Promise((resolve) => {
      const url = new URL(`${endpoint}/socket`, location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(url)
      let opened = false
      let ended = false
      let ping: ReturnType<typeof setInterval> | undefined
      let confirm: ReturnType<typeof setTimeout> | undefined
      let watchdog: ReturnType<typeof setTimeout> | undefined
      let pings = 0
      let pongs = 0
      /** The last edit sent per document, until a `pong` shows the hub had it. */
      const unconfirmed = new Map<string, {document: LiveEditDocument; at: number; ping: number}>()

      /** Stop using this socket, once; a dead socket may take minutes to fire `close`. */
      const end = (resendUnconfirmed = true) => {
        if (ended) return
        ended = true
        clearTimeout(timeout)
        clearInterval(ping)
        clearTimeout(confirm)
        clearTimeout(watchdog)
        if (socket === edit) socket = null
        ws.close()
        resolve(null)
        if (!opened || !resendUnconfirmed) return
        // The hub may not have had the last edits before the socket dropped: send them again,
        // unless a newer one is about to go anyway.
        const now = Date.now()
        for (const {document, at} of unconfirmed.values()) {
          if (now - at < RESEND_MS && !senders.get(document._id)?.pending) resend(document)
        }
      }

      const beat = () => {
        clearTimeout(confirm)
        confirm = undefined
        try {
          ws.send('ping')
        } catch {
          // Not open after all; `close` follows.
        }
        pings += 1
        watchdog ??= setTimeout(end, PONG_TIMEOUT_MS)
      }

      const edit: EditSocket = {
        isOpen: () => !ended && ws.readyState === WebSocket.OPEN,
        send(document) {
          ws.send(JSON.stringify({document, seq: nextSeq()}))
          unconfirmed.set(document._id, {document, at: Date.now(), ping: pings})
          confirm ??= setTimeout(beat, CONFIRM_MS)
        },
        probe: beat,
        close: () => end(false),
      }

      // An upgrade nothing answers (Vite dev) neither opens nor closes: give up on it.
      const timeout = setTimeout(end, SOCKET_OPEN_TIMEOUT_MS)
      ws.addEventListener('open', () => {
        if (ended) return
        clearTimeout(timeout)
        opened = true
        ping = setInterval(beat, PING_MS)
        resolve(edit)
      })
      ws.addEventListener('message', (event) => {
        if (ended) return
        // Any frame shows the socket is alive.
        clearTimeout(watchdog)
        watchdog = undefined
        if (event.data !== 'pong') return
        pongs += 1
        // Pong `n` answers ping `n`: the hub had every edit sent before that ping.
        for (const [id, sent] of unconfirmed) if (sent.ping < pongs) unconfirmed.delete(id)
      })
      ws.addEventListener('close', () => end())
    })
  }

  /** The edit socket, opened on first use and reopened after it drops. */
  function editSocket(
    client: SanityClient,
    userId: string | undefined,
  ): Promise<EditSocket | null> {
    context = {client, userId}
    listen()
    if (socket?.isOpen()) return Promise.resolve(socket)
    if (paused() || Date.now() < socketRetryAt) return Promise.resolve(null)
    opening ??= (async () => {
      let ws = await openSocket()
      // A refused upgrade (no session cookie yet) only shows as a close: start one and retry.
      // Once per page: a socket that never opens (Vite dev) would otherwise create a preview
      // secret at every retry. Later, a refused POST (401) renews the cookie.
      if (!ws && !socketSession) {
        socketSession = true
        if (await startSession(client, userId)) ws = await openSocket()
      }
      socketRetryAt = ws ? 0 : Date.now() + SOCKET_RETRY_MS
      socket = ws?.isOpen() ? ws : null
      return socket
    })().finally(() => (opening = null))
    return opening
  }

  async function send(
    document: LiveEditDocument,
    client: SanityClient,
    userId: string | undefined,
  ) {
    // Never wait for the socket: use it when it is open, otherwise POST this edit and let the
    // socket open (or reopen) in the background for the next one.
    if (socket?.isOpen()) {
      socket.send(document)
      return
    }
    void editSocket(client, userId)
    try {
      let response = await post(document)
      if (response.status === 401 && (await startSession(client, userId))) {
        response = await post(document)
        // A fresh session refused too: don't make a preview secret on every keystroke.
        if (response.status === 401) pausedUntil = Date.now() + PAUSE_MS
      }
      // No route (a Studio not served by the storefront): stop trying. No hub: try again later.
      if (response.status === 404) disabled = true
      if (response.status === 503) pausedUntil = Date.now() + PAUSE_MS
    } catch {
      // Offline or the storefront is down; the saved draft still reaches the hub.
    }
  }

  /** Send an edit the hub may have missed, as the latest of its document. */
  function resend(document: LiveEditDocument) {
    if (context && !paused()) void send(document, context.client, context.userId)
  }

  /**
   * The network is back, or the Studio is visible again: check the open socket, or reopen it now
   * instead of on the next edit.
   */
  function wake() {
    if (socket?.isOpen()) socket.probe()
    else if (context && !paused() && users > 0) {
      socketRetryAt = 0
      void editSocket(context.client, context.userId)
    }
  }

  function listen() {
    if (listening || typeof window === 'undefined') return
    listening = true
    window.addEventListener('online', wake)
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) wake()
    })
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') wake()
      })
    }
  }

  function queue(document: LiveEditDocument, client: SanityClient, userId: string | undefined) {
    if (paused()) return
    context = {client, userId}
    let sender = senders.get(document._id)
    if (!sender) senders.set(document._id, (sender = {pending: null, timer: null}))
    sender.pending = document
    if (sender.timer) return
    const flush = () => {
      const next = sender.pending
      sender.pending = null
      if (!next) {
        sender.timer = null
        return
      }
      void send(next, client, userId)
      sender.timer = setTimeout(flush, THROTTLE_MS)
    }
    flush()
  }

  /** Close the socket once no form has used it for a while; one opening now closes once open. */
  function closeIdle() {
    idleTimer = undefined
    if (users > 0) return
    socket?.close()
    socket = null
    void opening?.then((opened) => {
      if (users === 0) {
        opened?.close()
        if (socket === opened) socket = null
      }
    })
  }

  /**
   * A document form is open: keep the socket. Returns the function that says it closed (or was
   * hidden); the socket closes {@link IDLE_CLOSE_MS} after the last one, and the next form opens it.
   */
  function retain(): () => void {
    users += 1
    clearTimeout(idleTimer)
    idleTimer = undefined
    let released = false
    return () => {
      if (released) return
      released = true
      users -= 1
      if (users === 0) idleTimer = setTimeout(closeIdle, IDLE_CLOSE_MS)
    }
  }

  return {editSocket, queue, retain}
}

export type LiveEditTransport = ReturnType<typeof createLiveEditTransport>
