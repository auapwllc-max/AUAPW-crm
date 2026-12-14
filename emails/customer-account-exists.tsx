import { Link, Text } from "react-email"
import { EMAIL_BRAND } from "./brand"
import { BrandLayout } from "./brand-layout"

export interface CustomerAccountExistsEmailProps {
  signInUrl: string
  resetUrl: string
  siteUrl?: string
}

export default function CustomerAccountExistsEmail({
  signInUrl,
  resetUrl,
  siteUrl = EMAIL_BRAND.siteUrl,
}: CustomerAccountExistsEmailProps) {
  return (
    <BrandLayout
      preview="You already have an AUAPW LLC account"
      eyebrow="Account"
      title="You already have an account"
      siteUrl={siteUrl}
      cta={{ href: signInUrl, label: "Sign in" }}
    >
      <Text className="m-0 mb-4 text-[15px] leading-6 text-brand-ink">
        Someone asked to create an AUAPW LLC customer account with this email address. An account already exists, so
        no new account was made.
      </Text>
      <Text className="m-0 mb-4 text-[15px] leading-6 text-brand-ink">
        Forgot your password?{" "}
        <Link href={resetUrl} className="font-bold text-brand-ink underline">
          Reset it here
        </Link>
        .
      </Text>
      <Text className="m-0 text-sm leading-6 text-brand-mute">If this was not you, you can ignore this email.</Text>
    </BrandLayout>
  )
}

CustomerAccountExistsEmail.PreviewProps = {
  signInUrl: "https://allusedautopartswarehouse.com/sign-in",
  resetUrl: "https://allusedautopartswarehouse.com/forgot-password",
  siteUrl: EMAIL_BRAND.siteUrl,
} satisfies CustomerAccountExistsEmailProps
