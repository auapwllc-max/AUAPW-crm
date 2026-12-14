# Support team reviews queue

New Google Business Profile, Trustpilot and BBB reviews go to the Support team only. Each one is assigned to an available Support team member, who writes the reply in the portal, posts it on the review site, and marks it replied.

## Where reviews come from

All three sites email `info@auapw.com` for every new review. The portal reads only those emails (read-only Gmail access) from one mailbox that an admin picks:

1. The admin connects the Gmail that receives the review emails in **Calls & email**.
2. On **Customer reviews**, the admin presses **Read review emails from …**.
3. Every 15 minutes the scheduled run reads new review emails (the first run looks back 30 days), adds each review once and assigns waiting reviews.

An email counts only if its sender address is the site's own (`businessprofile-noreply@google.com`, `noreply.notifications@trustpilot.com`, `customerreviews@…bbb.org`) and Gmail's sender checks passed. What each email holds:

| Site | Name | Stars | Text | Link |
| --- | --- | --- | --- | --- |
| Google | yes | yes | yes, or "rating only" | the review in Business Profile |
| Trustpilot | yes | yes | the review title | the review in Trustpilot Business |
| BBB | yes | no | no | BBB business login |

Team members can also add a review by hand (for example one seen on the site without an email).

### Why not the sites' APIs

- **Google:** the Business Profile Reviews API can list reviews and post replies, but the Google Cloud project must first be approved for Business Profile APIs and the owner must sign in. Once approved, a direct sync and "post reply" can replace the email intake for Google.
- **Trustpilot:** reading private reviews and replying need the paid API module and a business-user sign-in. AUAPW is on the Starter plan.
- **BBB:** the BBB API is read-only, approval-only and internal-use; replies are only possible in the BBB business login.

## Assignment

A waiting review goes to the Support department member (Department routing) who is opted in as available with a live presence, and who has waited longest since their last review. Work limits set in My team are respected. Nobody outside the Support department is ever assigned a review. When nobody is available, reviews wait and are assigned as soon as someone becomes available.

## Who can do what

| | Support agent | Manager | Admin |
| --- | --- | --- | --- |
| See the queue | own and unassigned | all | all |
| Take an unassigned review | yes | no | no |
| Draft with AI, save draft, close with no reply | own reviews | yes | yes |
| Mark replied | own reviews | no | no |
| Reassign | no | yes | yes |
| Choose the review mailbox | no | no | yes |

The AI draft uses the built-in Workers AI only. Drafts that include links, email addresses or phone numbers are replaced with a plain starter reply. Agents always read and edit the draft before posting it.

Nothing in this module posts on a review site or emails a customer.

## Setup

Apply `support-reviews-schema.sql` to the operations database (`OPS`) after `collaboration-schema.sql`, `routing-schema.sql`, `comms-schema.sql` and `dashboards-schema.sql`. Without it, the page says the queue is not set up and the scheduled step does nothing.
