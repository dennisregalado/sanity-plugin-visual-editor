/** Reading a live ticket (`<hub>.<expires>.<signature>`) in the tab. */

/** How long before its ticket expires an idle tab refreshes the page for a new one. */
export const TICKET_RENEW_MS = 5 * 60_000

function parts(ticket: string | undefined) {
  if (!ticket) return null
  const last = ticket.lastIndexOf('.')
  const middle = ticket.lastIndexOf('.', last - 1)
  return middle > 0 ? {hub: ticket.slice(0, middle), expires: ticket.slice(middle + 1, last)} : null
}

/** The hub a ticket names, to tell when the tab must move. */
export function ticketHub(ticket: string | undefined): string | null {
  return parts(ticket)?.hub ?? null
}

/** When a ticket stops opening sockets and polls (ms since the epoch), or `null`. */
export function ticketExpires(ticket: string | undefined): number | null {
  const expires = Number(parts(ticket)?.expires)
  return Number.isInteger(expires) && expires > 0 ? expires * 1000 : null
}
