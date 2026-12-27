export const metadata = { title: 'Forgot password | AUAPW LLC', robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

import { ForgotPasswordForm } from '@/components/account-email-forms'

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />
}
