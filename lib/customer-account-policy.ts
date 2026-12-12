/** Shared, non-secret settings for the public customer account flows. */

/** One message for every accepted create-account request, whether or not the
 * email already has an account, so the response never reveals who is a customer. */
export const CREATE_ACCOUNT_MESSAGE = "If that email can be used, we've sent a link to it. Check your inbox."
export const FORGOT_PASSWORD_MESSAGE = "If an account exists for that email, we've sent a link to reset your password. Check your inbox."

export const INVITE_EXPIRES_HOURS = 72
export const PASSWORD_RESET_EXPIRES_SECONDS = 60 * 60
/** Matches the sign-up form and Better Auth's default minimum. */
export const MIN_PASSWORD_LENGTH = 8

export const CREATE_ACCOUNT_LIMITS = {
  perEmail: { bucket: 'customer-invite:email', max: 3, windowSeconds: 60 * 60 },
  perIp: { bucket: 'customer-invite:ip', max: 10, windowSeconds: 60 * 60 },
} as const

export const PASSWORD_RESET_LIMITS = {
  perEmail: { bucket: 'customer-reset:email', max: 3, windowSeconds: 60 * 60 },
  perIp: { bucket: 'customer-reset:ip', max: 10, windowSeconds: 60 * 60 },
} as const
