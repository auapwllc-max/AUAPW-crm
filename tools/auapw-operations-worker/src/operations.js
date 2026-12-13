// Operations overview for managers and the administrator (build phase 5):
// what needs action now across the leads board and the three team queues.
import { rank, rows, one } from './data.js';
import { LEAD_STAGES, listApprovals } from './lead-board.js';
import { FLOW_TEAMS } from './order-flow.js';

function issue(message,status=400,code='OPERATIONS_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.operations=true;throw error;}
async function optional(promise,fallback){try{return await promise;}catch(error){if(/no such table/i.test(String(error?.message||'')))return fallback;throw error;}}

export async function getOperationsSummary(env,user){
 if(rank(user)<3)issue('Only managers and the administrator can open the operations overview.',403,'OPERATIONS_FORBIDDEN');
 const [approvals,stages,queues,attention]=await Promise.all([
  listApprovals(env,user),
  optional(rows(env.OPS,'SELECT stage,count(*) AS n FROM ops_lead_stages GROUP BY stage'),null),
  optional(rows(env.OPS,"SELECT team,stage,count(*) AS n,sum(assigned_to='') AS untaken FROM ops_order_flow WHERE team<>'done' GROUP BY team,stage"),null),
  optional(one(env.OPS,"SELECT sum(assigned_to='') AS untaken,sum(dispute<>'none') AS disputes FROM ops_order_flow WHERE team<>'done'"),null),
 ]);
 const stageCounts=new Map((stages||[]).map(row=>[row.stage,Number(row.n)]));
 const queueRows=queues||[];
 return {
  alerts:{approvalsWaiting:approvals.rows.length,ordersNotTaken:Number(attention?.untaken||0),openDisputes:Number(attention?.disputes||0)},
  approvals:approvals.rows,
  leadsByStage:stages?LEAD_STAGES.map(stage=>({key:stage.key,label:stage.label,count:stageCounts.get(stage.key)||0})):null,
  queues:queues?FLOW_TEAMS.map(team=>({key:team.key,label:team.label,stages:team.stages.filter(stage=>!stage.handoff).map(stage=>{const row=queueRows.find(item=>item.team===team.key&&item.stage===stage.key);return {key:stage.key,label:stage.label,count:Number(row?.n||0),untaken:Number(row?.untaken||0)};})})):null,
  notes:['Lead counts include only leads someone has moved on the board; leads never moved stay in New.','Monthly money figures and activity stay on the Dashboard, and per-agent results are under Agent results.'],
  asOf:new Date().toISOString()};
}
