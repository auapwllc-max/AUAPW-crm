import { Text } from "react-email"
import { EMAIL_BRAND } from "./brand"
import { BrandLayout } from "./brand-layout"

export interface CustomerPasswordResetEmailProps {
  resetUrl: string
  expiresMinutes: number
  siteUrl?: string
}

export default function CustomerPasswordResetEmail({
  resetUrl,
  expiresMinutes,
  siteUrl = EMAIL_BRAND.siteUrl,
}: CustomerPasswordResetEmailProps) {
  return (
    <BrandLayout
      preview="Reset your AUAPW LLC account password"
      eyebrow="Account security"
      title="Reset your password"
      documentLabel="Secure"
      siteUrl={siteUrl}
      cta={{ href: resetUrl, label: "Choose a new password" }}
    >
      <Text className="m-0 mb-4 text-[15px] leading-6 text-brand-ink">
        We received a request to reset the password for your AUAPW LLC customer account. The link expires in{" "}
        {expiresMinutes} minutes and can be used once.
      </Text>
      <Text className="m-0 text-sm leading-6 text-brand-mute">
        If you did not ask for this, ignore this email. Your password will not change.
      </Text>
    </BrandLayout>
  )
}

CustomerPasswordResetEmail.PreviewProps = {
  resetUrl: "https://allusedautopartswarehouse.com/reset-password?token=preview",
  expiresMinutes: 60,
  siteUrl: EMAIL_BRAND.siteUrl,
} satisfies CustomerPasswordResetEmailProps
