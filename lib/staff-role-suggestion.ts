/** Suggests a department role from a short job description. It only ever returns a department role: access stays
 * Limited, and nothing is created or sent until the administrator presses Create & email invitation. */
export const SUGGESTABLE_ROLES = ['sales_agent', 'support_team', 'buying_team', 'finance_team', 'developer_team'] as const
export type SuggestedRole = typeof SUGGESTABLE_ROLES[number]
export type RoleSuggestion = { role: SuggestedRole; source: 'ai' | 'keywords'; reason: string }

const KEYWORDS: ReadonlyArray<readonly [SuggestedRole, RegExp]> = [
  ['support_team', /\b(support|customer\s*(service|care|success)|help\s*desk|chat|complaint|returns?)\b/i],
  ['sales_agent', /\b(sales?|quotes?|leads?|dialer|account\s*executive|business\s*development|closer)\b/i],
  ['buying_team', /\b(buy(er|ing)?|purchas\w*|sourcing|procure\w*|inventory|supplier|vendor)\b/i],
  ['finance_team', /\b(financ\w*|accountant|accounting|billing|bookkeep\w*|payments?|payroll)\b/i],
  ['developer_team', /\b(develop\w*|engineer\w*|software|programmer|\bit\b|tech(nical)?|website)\b/i],
]
const LABELS: Record<SuggestedRole, string> = { sales_agent: 'Sales', support_team: 'Support', buying_team: 'Buying', finance_team: 'Finance', developer_team: 'Development' }

export function cleanDescription(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length >= 2 && text.length <= 120 ? text : null
}

/** Keyword match, used when no model answer is available. Returns null when nothing matches. */
export function suggestByKeywords(description: string): RoleSuggestion | null {
  for (const [role, pattern] of KEYWORDS) {
    if (pattern.test(description)) return { role, source: 'keywords', reason: `“${description}” looks like a ${LABELS[role]} job.` }
  }
  return null
}

/** Picks the single allowed role named in a model reply, or null when it names none or more than one. */
export function parseModelRole(reply: string): SuggestedRole | null {
  const found = SUGGESTABLE_ROLES.filter(role => new RegExp(`\\b${role}\\b`, 'i').test(reply))
  return found.length === 1 ? found[0] : null
}

export async function suggestStaffRole(description: string, ask?: (description: string) => Promise<string>): Promise<RoleSuggestion | null> {
  if (ask) {
    try {
      const role = parseModelRole(await ask(description))
      if (role) return { role, source: 'ai', reason: `The AI matched “${description}” to the ${LABELS[role]} department.` }
    } catch { /* fall back to keywords; the administrator can still choose by hand */ }
  }
  return suggestByKeywords(description)
}
