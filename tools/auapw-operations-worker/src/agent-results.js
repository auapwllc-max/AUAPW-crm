// Agent results pages (build phase 4). Each Sales or Staff agent sees only
// their own page; managers and the administrator see everyone's. Profit is the
// known-cost margin on paid orders currently assigned to the agent, from the
// existing monthly report; orders without entered costs are left out, never
// counted as zero.
import { rank, one, rows } from './data.js';
import { withPortalAccess, portalTeam } from './portal-access.js';
import { getDashboardMetrics } from './dashboard-metrics.js';
import { reportingPeriods } from './periods.js';

const FIRST_STAGES = ['to_invoice','to_source','to_follow_up'];
const MIDDLE_STAGES = ['invoiced','ready_to_ship','in_progress'];
function issue(message,status=400,code='AGENT_RESULTS_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.agentResults=true;throw error;}
async function optional(promise){try{return await promise;}catch(error){if(/no such table/i.test(String(error?.message||'')))return null;throw error;}}

async function targetAgent(env,viewer,agentId){
 const id=agentId==='me'?viewer.id:agentId;
 if(typeof id!=='string'||!id||id.length>200)issue('Choose an agent.');
 if(id!==viewer.id&&rank(viewer)<3)issue('You can see only your own results.',403,'AGENT_RESULTS_FORBIDDEN');
 if(id===viewer.id){if(!['sales','staff'].includes(viewer.role))issue('Results pages are for Sales and Staff accounts. Use the dashboard for the whole business.',404,'AGENT_RESULTS_NOT_AGENT');return viewer;}
 const person=await one(env.READ,"SELECT id,name,email,role,is_active FROM users WHERE id=?",[id]);
 if(!person||!['sales','staff'].includes(person.role))issue('Agent not found.',404,'AGENT_RESULTS_NOT_FOUND');
 return withPortalAccess(env,{...person,is_active:Number(person.is_active)});
}

async function workCounts(env,agent){
 const leads=await optional(rows(env.OPS,"SELECT COALESCE(l.stage,'new') AS stage,count(*) AS n FROM record_state s LEFT JOIN ops_lead_stages l ON l.record_id=s.record_id WHERE s.module='leads' AND s.assigned_to=? GROUP BY COALESCE(l.stage,'new')",[agent.id]))
  ??await rows(env.OPS,"SELECT 'new' AS stage,count(*) AS n FROM record_state WHERE module='leads' AND assigned_to=?",[agent.id]);
 const flow=await optional(rows(env.OPS,"SELECT stage,count(*) AS n FROM ops_order_flow WHERE assigned_to=? AND team<>'done' GROUP BY stage",[agent.id]))||[];
 const count=(list,keys)=>list.filter(row=>keys.includes(row.stage)).reduce((sum,row)=>sum+Number(row.n),0);
 return {pending:count(leads,['new','contacted'])+count(flow,FIRST_STAGES),inProgress:count(leads,['quote_sent','negotiating','payment_pending'])+count(flow,MIDDLE_STAGES)};
}
// Pending and in-progress counts for every agent at once, for the day reports.
export async function openWorkByAgent(env){
 const leads=await optional(rows(env.OPS,"SELECT s.assigned_to AS agent,COALESCE(l.stage,'new') AS stage,count(*) AS n FROM record_state s LEFT JOIN ops_lead_stages l ON l.record_id=s.record_id WHERE s.module='leads' AND s.assigned_to<>'' GROUP BY s.assigned_to,COALESCE(l.stage,'new')"))
  ??await rows(env.OPS,"SELECT assigned_to AS agent,'new' AS stage,count(*) AS n FROM record_state WHERE module='leads' AND assigned_to<>'' GROUP BY assigned_to");
 const flow=await optional(rows(env.OPS,"SELECT assigned_to AS agent,stage,count(*) AS n FROM ops_order_flow WHERE assigned_to<>'' AND team<>'done' GROUP BY assigned_to,stage"))||[];
 const totals=new Map(),add=(agent,key,n)=>{const entry=totals.get(agent)||{pending:0,inProgress:0};entry[key]+=Number(n);totals.set(agent,entry);};
 for(const row of leads){if(['new','contacted'].includes(row.stage))add(row.agent,'pending',row.n);else if(['quote_sent','negotiating','payment_pending'].includes(row.stage))add(row.agent,'inProgress',row.n);}
 for(const row of flow){if(FIRST_STAGES.includes(row.stage))add(row.agent,'pending',row.n);else if(MIDDLE_STAGES.includes(row.stage))add(row.agent,'inProgress',row.n);}
 return totals;
}
async function closedIn(env,agent,from,to){
 const row=await one(env.OPS,"SELECT sum(action='lead_stage_changed' AND outcome='won') AS won,sum(action='order_handed_on') AS handed FROM events WHERE actor_id=? AND created_at>=? AND created_at<?",[agent.id,from,to]);
 return {wonLeads:Number(row?.won||0),ordersHandedOn:Number(row?.handed||0),total:Number(row?.won||0)+Number(row?.handed||0)};
}
function money(summary){const margin=summary?.financials?.margin;return {revenueCents:Number.isFinite(summary?.financials?.paidRevenueCents)?summary.financials.paidRevenueCents:null,profitCents:Number.isFinite(margin?.amountCents)?margin.amountCents:null};}

export async function getAgentResults(env,viewer,agentId){
 const agent=await targetAgent(env,viewer,agentId),windows=reportingPeriods();
 const [counts,thisMonth,lastMonth]=await Promise.all([workCounts(env,agent),closedIn(env,agent,windows.current.from,windows.asOf),closedIn(env,agent,windows.previous.from,windows.previous.to)]);
 // The report is built exactly as the agent's own dashboard sees it.
 let finance=null,financeNote='';
 try{const report=await getDashboardMetrics(env,agent,{period:'this_month'});finance={thisMonth:money(report.current),lastMonth:money(report.previous)};}
 catch(error){financeNote=error?.status===403?'This agent’s team does not work with orders, so there is no profit figure.':'Profit could not be calculated just now.';}
 const team=agent.portalTeam?portalTeam(agent.portalTeam):null;
 return {agent:{id:agent.id,name:agent.name||agent.email||'Agent',role:agent.role,team:team?.key||null,teamLabel:team?.label||null},
  closed:{thisMonth,lastMonth},pending:counts.pending,inProgress:counts.inProgress,profit:finance,profitNote:financeNote||'Profit is the margin on paid orders assigned to this agent where actual costs were entered. Orders without costs are left out.',
  timezone:windows.timezone,asOf:windows.asOf,viewer:viewer.id===agent.id?'self':'manager'};
}

export async function listAgents(env,viewer){
 if(rank(viewer)<3)issue('Only managers and the administrator can see every agent.',403,'AGENT_RESULTS_FORBIDDEN');
 const people=await rows(env.READ,"SELECT id,name,email,role,is_active FROM users WHERE role IN ('sales','staff') ORDER BY name,id");
 const teams=await optional(rows(env.OPS,'SELECT user_id,team FROM ops_portal_access'))||[];const byUser=new Map(teams.map(row=>[row.user_id,row.team]));
 return {rows:people.map(person=>({id:person.id,name:person.name||person.email,role:person.role,isActive:Number(person.is_active)===1,team:byUser.get(person.id)||null,teamLabel:portalTeam(byUser.get(person.id))?.label||null}))};
}
