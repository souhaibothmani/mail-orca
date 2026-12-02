// The people the composer suggests: everyone seen in the inboxes, on opened mails, or written to.
// Pure: the worker keeps the index in storage and feeds it.
import type { Person } from './protocol'

export type Known = { name: string; email: string; /** how often seen */ count: number; /** ms */ last: number }

export type Index = Record<string, Known>

/** People kept, at most: the ones seen least often and longest ago go first. */
export const KEPT_PEOPLE = 3000

/** Addresses that never make useful suggestions. */
const NOISE = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|bounces?)[@+.-]/i

/**
 * Adds people to the index. `weight` says how much a sighting counts: someone you write to
 * counts more than someone who wrote to you.
 */
export function remember(index: Index, people: Person[], weight: number, when: number): Index {
  for (const p of people) {
    const email = p.email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || NOISE.test(email)) continue
    const before = index[email]
    const name = p.name && p.name !== p.email ? p.name : (before?.name ?? '')
    index[email] = { name, email, count: (before?.count ?? 0) + weight, last: Math.max(before?.last ?? 0, when) }
  }
  const keys = Object.keys(index)
  if (keys.length > KEPT_PEOPLE) {
    const order = keys.sort((a, b) => index[a].count - index[b].count || index[a].last - index[b].last)
    for (const k of order.slice(0, keys.length - KEPT_PEOPLE)) delete index[k]
  }
  return index
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

/**
 * How well one person matches what is typed: every word must start a word of the name or of the
 * address (before the @, split on . _ -), or the start of the domain. 0 = no match.
 */
export function score(p: { name: string; email: string }, query: string): number {
  const words = fold(query).split(/[\s,;<>"]+/).filter(Boolean)
  if (!words.length) return 0
  const [local, domain = ''] = fold(p.email).split('@')
  const nameWords = fold(p.name).split(/[\s.,'-]+/).filter(Boolean)
  const mailWords = local.split(/[._+-]+/).filter(Boolean)
  let total = 0
  for (const w of words) {
    if (local.startsWith(w) || fold(p.email).startsWith(w)) total += 4
    else if (nameWords.some((n) => n.startsWith(w))) total += 3
    else if (mailWords.some((m) => m.startsWith(w))) total += 2
    else if (domain.startsWith(w)) total += 1
    else return 0
  }
  return total
}

/** The best matches: how well they match, then how often and how lately they were seen. */
export function suggest(index: Index, query: string, limit = 8, exclude: string[] = []): Person[] {
  const skip = new Set(exclude.map((e) => e.toLowerCase()))
  return Object.values(index)
    .filter((k) => !skip.has(k.email))
    .map((k) => ({ k, s: score(k, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.k.count - a.k.count || b.k.last - a.k.last)
    .slice(0, limit)
    .map(({ k }) => ({ name: k.name, email: k.email }))
}
