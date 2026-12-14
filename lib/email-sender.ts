type MailEnvironment = Record<string, string | undefined>

/** Account setup mail requires an explicitly configured, non-test sender.
 * This validates syntax only; the provider must still verify the domain. */
export function accountEmailSender(env: MailEnvironment = process.env): string | null {
  const explicit = env.ADMIN_RESET_FROM?.trim() || env.EMAIL_FROM?.trim()
  const domain = env.RESEND_EMAIL_DOMAIN?.trim()
  const sender = explicit || (domain ? `AUAPW Website <notifications@${domain}>` : null)
  if (!sender || /[\r\n\u0000]/.test(sender)) return null
  const address = sender.includes('<') ? sender.match(/^[^<>]{1,120}<([^<>]+)>$/)?.[1]?.trim() : sender
  if (!address || address.length > 254 || !/^[^\s<>@]+@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(address)) return null
  if (address.split('@')[1].toLowerCase() === 'resend.dev') return null
  return sender
}

/** HTTPS origin used to build links in account emails. Configured, never
 * derived from request headers, so a forged Host cannot redirect the link. */
export function accountLinkOrigin(env: MailEnvironment = process.env): string | null {
  const configured = env.AUAPW_PUBLIC_URL?.trim() || env.BETTER_AUTH_URL?.trim()
  if (!configured) return null
  try {
    const url = new URL(configured)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.origin
  } catch { return null }
}
