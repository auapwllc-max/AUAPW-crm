/** End-of-day reports written by each agent's own team assistant (Sales Popat for a Sales agent,
 * and so on). The assistant sees counts and the records the agent moved, by record reference and
 * stage only: no customer names, contact details, VIN, ZIP or payment values. When the assistant
 * is paused, unavailable or over its daily limit, the caller posts the plain counts instead. */
import { AI_MODEL, reserveBudget } from './ai.js';
import { policy } from './data.js';
import { brandClean } from './assistant-scope.js';

const TEAM_POPAT = Object.freeze({ sales: 'Sales Popat', support: 'Support Popat', buying: 'Buying Popat', shipping: 'Shipping Popat' });
const WORK_ACTIONS = ['pipeline_stage_changed', 'handoff_step_advanced', 'handoff_step_completed', 'note_added', 'record_message_added', 'crm_followup_created', 'workflow_status_changed'];
const TIMEOUT_MS = 20000, MAX_TEXT = 1200, MAX_RECORDS = 15;

async function optional(db, sql, params = []) { try { if (typeof db?.prepare !== 'function') return null; return (await db.prepare(sql).bind(...params).all()).results || []; } catch { return null; } }
function words(value) { return String(value || '').replace(/_/g, ' '); }
export function teamAssistantFor(teams) { const team = ['sales', 'support', 'buying', 'shipping'].find(key => (teams || []).includes(key)); return team ? { team, label: TEAM_POPAT[team] } : { team: null, label: 'AUAPW Popat' }; }

/** What the agent worked on, per record: the record reference and the actions taken (stage moves name the new stage). */
function workList(rows) {
  const byRecord = new Map();
  for (const row of rows) {
    const key = row.module + ':' + row.record_id; if (!row.record_id) continue;
    if (!byRecord.has(key)) byRecord.set(key, { record: (row.module === 'orders' ? 'order ' : 'lead ') + String(row.record_id).slice(0, 40), actions: [] });
    const entry = byRecord.get(key), action = row.action === 'pipeline_stage_changed' ? 'moved to ' + words(row.outcome) : words(row.action).replace(/^crm /, '');
    if (!entry.actions.includes(action) && entry.actions.length < 4) entry.actions.push(action);
  }
  return [...byRecord.values()].slice(0, MAX_RECORDS);
}
async function ask(env, assistant, person, facts) {
  const system = `You are ${assistant}, the AUAPW ${assistant.replace(' Popat', '')} team assistant. Write a team member's end-of-day report for the team chat from the facts given. Use 3 to 5 short sentences: what they worked on, what is still open, and the most useful next step for tomorrow. Use only the facts. Do not mention customer names, contact details, prices or payment details. Plain text, no lists, no greeting.`;
  let timer;
  try {
    const run = env.AI.run(AI_MODEL, { messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(facts) }], temperature: 0.2, max_tokens: 400, stream: false });
    const output = await Promise.race([run, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); })]);
    const text = typeof output?.response === 'string' ? output.response : null;
    if (!text) return null;
    const clean = brandClean(env, text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\n{3,}/g, '\n\n').trim()).slice(0, MAX_TEXT);
    return clean.length >= 20 ? clean : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

/** Returns Map(userId -> { assistant, text }) for the agents the assistant could write for. Never throws. */
export async function writeDayReports(env, agents, { start, end, max = 25 } = {}) {
  const written = new Map();
  try {
    if (!agents?.length || typeof env?.AI?.run !== 'function') return written;
    if (!(await policy(env)).enabled) return written;
    const ids = JSON.stringify(agents.map(person => person.userId));
    const [members, events] = await Promise.all([
      optional(env.OPS, 'SELECT user_id,team FROM ops_team_members WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
      optional(env.OPS, `SELECT actor_id,module,record_id,action,outcome FROM events WHERE created_at>=? AND created_at<? AND actor_id IN (SELECT value FROM json_each(?)) AND action IN (${WORK_ACTIONS.map(() => '?').join(',')}) AND module IN ('leads','orders') ORDER BY created_at LIMIT 3000`, [start, end, ids, ...WORK_ACTIONS]),
    ]);
    for (const person of agents.slice(0, max)) {
      const teams = (members || []).filter(row => row.user_id === person.userId).map(row => row.team), helper = teamAssistantFor(teams);
      if (!(await reserveBudget(env).catch(() => null))) break;
      const facts = { name: String(person.name || 'Team member').split(/\s+/)[0].slice(0, 40), team: helper.team || 'not set', counts: person.counts, recordsWorked: workList((events || []).filter(row => row.actor_id === person.userId)), callsCounted: false };
      const text = await ask(env, helper.label, person, facts);
      if (text) written.set(person.userId, { assistant: helper.label, text });
    }
  } catch { }
  return written;
}
