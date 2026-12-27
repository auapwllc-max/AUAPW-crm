/** What changed in the CRM, in plain words, for the owner's daily report ("What's new in the CRM").
 * Add one line here in every change that goes live. Each line is reported once: the first daily
 * report built after the change is live lists it, and later reports do not repeat it.
 * Keep ids stable and unique. Plain words only: no customer data, links or secrets. */
export const RELEASE_NOTES = Object.freeze([
  Object.freeze({ id: '2026-12-13-dashboards', date: '2026-12-13', text: 'Staff dashboards: 7 lead stages, a manager check before Negotiating, per-agent work limits, Limited access with an assistant switch, agent results, AI day reports in the team chat, a sales help panel and a leads board.' }),
  Object.freeze({ id: '2026-12-13-access-plan', date: '2026-12-13', text: 'Access plan: Limited access now covers customers, tickets, chats, contacts and returns; invited people start Limited; each person has a Sales Dialer switch; Limited agents see JustCall history only for their own customers.' }),
  Object.freeze({ id: '2026-12-13-owner-daily', date: '2026-12-13', text: 'Admin Popat owner report: a daily report to the owner with money, team results, calls, problems and CRM changes, plus a spoken report by phone through the JustCall AI Voice Agent.' }),
]);
