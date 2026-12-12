export const metadata = { title: 'Create an account | AUAPW LLC', robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

import { CreateAccountForm } from '@/components/account-email-forms'

export default function CreateAccountPage() {
  return <CreateAccountForm />
}
