/** Role-locked AUAPW team assistants. Access is decided here on the server from the
 * account role and its oversight team membership; the browser only shows the result.
 * The owner/admin Main AI receives business-wide aggregates only: counts, cent totals
 * and per-agent activity counts. No contact details, card data, VIN or ZIP values. */
import { rank } from './data.js';
import { getDashboardMetrics } from './dashboard-metrics.js';
import { businessDayStart } from './oversight.js';

export const ASSISTANTS = Object.freeze([
 Object.freeze({id:'main',label:'Admin Popat',knowledge:'general'}),
 Object.freeze({id:'sales',label:'Sales Popat',knowledge:'sales'}),
 Object.freeze({id:'support',label:'Support Popat',knowledge:'support'}),
 Object.freeze({id:'buying',label:'Buying Popat',knowledge:'buying'}),
 Object.freeze({id:'shipping',label:'Shipping Popat',knowledge:'orders'}),
 Object.freeze({id:'logistics',label:'Logistics Popat',knowledge:'orders'}),
]);
export const ASSISTANT_IDS = Object.freeze(ASSISTANTS.map(item=>item.id));
const TEAMS = ['sales','support','buying','shipping'];
const CLAIM = /^(main|sales|support|buying|shipping|logistics):/;

export function assistantLabel(id,names){return (names&&typeof names[id]==='string'&&names[id])||ASSISTANTS.find(item=>item.id===id)?.label||'AUAPW Popat';}
/** "Popat" names: every team AI is called <Team> Popat by default, and each user may give
 * the AIs they can use their own name. Names are plain words only (letters, numbers, space,
 * . ' & -), 2–40 characters; an empty name goes back to the default. */
export function cleanAssistantName(value){
 if(value===undefined||value===null)return '';
 if(typeof value!=='string')throw Object.assign(new Error('Enter a name for your AI.'),{status:400});
 const name=value.normalize('NFC').replace(/\s+/g,' ').trim();
 if(!name)return '';
 const letters=[...name].length;
 if(letters<2||letters>40||!/^[\p{L}\p{N}][\p{L}\p{N} .'&-]*$/u.test(name))throw Object.assign(new Error('Use 2–40 letters or numbers for the AI name (spaces, . \' & - are fine).'),{status:400});
 return name;
}
export async function assistantNames(env,user){
 try{if(typeof env?.OPS?.prepare!=='function'||!user?.id)return {};
  const rows=(await env.OPS.prepare('SELECT assistant_id,name FROM ops_assistant_names WHERE user_id=? LIMIT 20').bind(user.id).all()).results||[];
  return Object.fromEntries(rows.filter(row=>ASSISTANT_IDS.includes(row.assistant_id)&&typeof row.name==='string'&&row.name).map(row=>[row.assistant_id,row.name.slice(0,40)]));
 }catch{return {};}
}
/** Save (or clear) the signed-in user's name for one of their own assistants. */
export async function saveAssistantName(env,user,input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Object.assign(new Error('Send the AI and its new name.'),{status:400});
 const id=String(input.assistant||''),name=cleanAssistantName(input.name);
 const allowed=await allowedAssistants(env,user);
 if(!allowed.ids.includes(id))throw Object.assign(new Error('You can only rename your own team AI.'),{status:403});
 if(typeof env?.OPS?.prepare!=='function')throw Object.assign(new Error('AI names are unavailable until operations storage is ready.'),{status:503});
 try{
  if(name)await env.OPS.prepare('INSERT INTO ops_assistant_names(user_id,assistant_id,name,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,assistant_id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at').bind(user.id,id,name,new Date().toISOString()).run();
  else await env.OPS.prepare('DELETE FROM ops_assistant_names WHERE user_id=? AND assistant_id=?').bind(user.id,id).run();
 }catch{throw Object.assign(new Error('AI names are unavailable until operations storage is ready.'),{status:503});}
 const names=await assistantNames(env,user);
 return {ok:true,assistant:id,name:assistantLabel(id,names),defaultName:assistantLabel(id),assistants:ASSISTANTS.filter(item=>allowed.ids.includes(item.id)).map(item=>{const label=assistantLabel(item.id,names);return label===item.label?{id:item.id,label}:{id:item.id,label,defaultLabel:item.label};})};
}
export function assistantKnowledgeTeam(id){return ASSISTANTS.find(item=>item.id===id)?.knowledge||'general';}
/** The assistant a turn was sent to is carried in its claim token as `<assistant>:<uuid>`.
 * Turns saved before assistants existed carry a bare UUID and return null. */
export function claimAssistant(token){const match=typeof token==='string'?CLAIM.exec(token):null;return match?match[1]:null;}
export function assistantClaim(id){if(!ASSISTANT_IDS.includes(id))throw new Error('Unknown assistant.');return id+':'+crypto.randomUUID();}

async function memberships(env,user){
 try{if(typeof env?.OPS?.prepare!=='function')return null;return (await env.OPS.prepare('SELECT team,is_manager FROM ops_team_members WHERE user_id=? ORDER BY team').bind(user.id).all()).results||[];}catch{return null;}
}
/** Which assistants this account may use. Admin/owner: every assistant, including Main.
 * Everyone else: only their own oversight team(s). Without membership rows the role decides:
 * sales → Sales AI, staff → Support AI, manager → every team assistant (not Main). */
export async function allowedAssistants(env,user){
 if(rank(user)>=4)return {ids:[...ASSISTANT_IDS],defaultAssistant:'main',basis:'admin'};
 const rows=await memberships(env,user),teams=new Set((rows||[]).map(row=>row.team).filter(team=>TEAMS.includes(team)));
 let basis='membership';
 if(!teams.size){
  basis='role';
  if(user.role==='sales')teams.add('sales');
  else if(user.role==='staff')teams.add('support');
  else if(user.role==='manager')TEAMS.forEach(team=>teams.add(team));
 }
 if(teams.has('shipping'))teams.add('logistics');
 const ids=ASSISTANT_IDS.filter(id=>id!=='main'&&teams.has(id));
 return {ids,defaultAssistant:ids[0]||null,basis};
}
export function forbiddenAssistantMessage(id,allowed){
 const own=allowed.ids.map(assistantLabel);
 return `${assistantLabel(id)} is limited to its own team${id==='main'?' and the business owner':''}. `+(own.length?`Use ${own.join(' or ')} for your work.`:'Your account has no team assistant yet. Ask an administrator to add you to a team.');
}

/* ------------------------------------------------------------------ prompts */
export const BRAND_LOCK = 'You work only for AUAPW (All Used Auto Parts Warehouse), a used auto parts business. Use only AUAPW policies, AUAPW published guidance and the AUAPW workflow (lead, quote, payment confirmation, buying, shipping, delivery, support). Never name, recommend, compare with or send anyone to another company, competitor, marketplace, parts retailer, salvage auction, junkyard chain or outside vendor, and never suggest buying or selling elsewhere. Refer to suppliers and carriers only generically (for example "the supplier" or "the carrier"). If a request is outside AUAPW work, politely decline in one short sentence and return to AUAPW work.';
const TEAM_SCOPE = Object.freeze({
 main:'You are the AUAPW Main AI for the owner and administrators. You cover every team (sales, support, buying, shipping, logistics) and finance management. When businessSummary is supplied it holds server-computed aggregates only: order counts, revenue, refund and receipt totals in USD cents, paid and unpaid counts, pipeline stage counts, handoff queue lengths and per-agent activity counts for today. Report these figures exactly, convert cents to dollars, compare this month with last month, call out risks (unpaid orders, refunds, long queues, agents with little activity, blocked or warned stage moves) and recommend concrete next steps. Never invent a figure that is not in businessSummary; say when a part is unavailable.',
 sales:'You are the AUAPW Sales AI. You help sales agents only with sales work: lead qualification, quoting, sales rebuttals and objection handling, follow-up plans, closing steps, call and lead summaries, daily guidance and sales reports from supplied facts. Coach the agent directly in plain words when a step is missing (for example a VIN before a quote, or payment confirmation before buying). Support, buying, shipping, logistics and finance questions belong to the Support AI, Buying AI, Shipping AI, Logistics AI or the owner\'s Main AI: say so in one sentence instead of answering them.',
 support:'You are the AUAPW Support AI. You help support agents only with customer support work: order questions, returns, warranty guidance from AUAPW policy, disputes, complaint handling, tone and customer history guidance. Sales rebuttals, quoting, buying, shipping and finance belong to the Sales AI, Buying AI, Shipping AI or the owner\'s Main AI: say so in one sentence instead of answering them.',
 buying:'You are the AUAPW Buying AI. You help the buying team only with sourcing work inside the AUAPW process: confirming fitment, VIN and part details, part condition and history checks, supplier follow-up and purchase readiness after payment is confirmed. Never name a supplier. Sales, support, shipping and finance belong to the other AUAPW assistants: say so in one sentence instead of answering them.',
 shipping:'You are the AUAPW Shipping AI. You help the shipping team only with order fulfilment: packing, freight and parcel readiness, tracking numbers, delivery status, damage and delay handling under AUAPW policy. Never name a carrier brand. Sales, support, buying and finance belong to the other AUAPW assistants: say so in one sentence instead of answering them.',
 logistics:'You are the AUAPW Logistics AI. You help logistics and shipping staff only with moving AUAPW orders: pickup scheduling, freight planning, route and delivery exceptions, tracking follow-up and dock readiness. Never name a carrier brand. Sales, support, buying and finance belong to the other AUAPW assistants: say so in one sentence instead of answering them.',
});
export function assistantSystemPrompt(id,base,name){const who=name||assistantLabel(id);return `${BRAND_LOCK} ${TEAM_SCOPE[id]||TEAM_SCOPE.sales} Your name is ${who}; say it only when someone asks who you are, never at the start of every reply. ${base}`;}

/* --------------------------------------------------------------- brand filter */
// Outside companies the assistants must never name. Extend with AI_BLOCKED_BRANDS
// (comma-separated, non-secret Worker variable) without a code change.
export const BLOCKED_BRANDS = Object.freeze(['eBay','Amazon','Craigslist','Facebook Marketplace','OfferUp','LKQ','Keystone Automotive','car-part.com','Car-Part','RockAuto','AutoZone',"O'Reilly",'Advance Auto Parts','NAPA Auto Parts','NAPA','PartsGeek','CarParts.com','Pull-A-Part','Pick-n-Pull','Pick n Pull','U-Pull-It','LKQ Pick Your Part','Copart','IAA','IAAI','Insurance Auto Auctions','Jasper Engines','Walmart','1A Auto','Summit Racing','JEGS','PartsTrader','Row52','Junkyard Search','GoEngines','Used Engines Inc']);
const REMOVED = '[outside company removed]';
// Look-alike letters from other scripts that NFKC does not fold (Cyrillic and Greek homoglyphs).
const CONFUSABLE = Object.freeze({a:'aа',b:'bЬв',c:'cсϲ',d:'dԁ',e:'eеё',h:'hһ',i:'iіїι',j:'jј',k:'kκк',m:'mм',n:'nп',o:'oоοσ',p:'pрρ',s:'sѕ',t:'tт',u:'uυ',x:'xхχ',y:'yуγ'});
const SEPARATOR = '[\\s._-]*';
function letter(char){const lower=char.toLowerCase(),set=CONFUSABLE[lower];return set?'['+set+set.toUpperCase()+']':char.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
/** Every name may be written with spaces, dots, dashes or underscores between words. A one-word name may also be
 * spelled out with those separators between two of its letters (e bay, E-Bay, Rock.Auto); digits stay attached (Row52). */
function escape(value){
 const words=value.split(/[\s-]+/).filter(Boolean);
 const isLetter=char=>/\p{L}/u.test(char);
 const word=part=>{const chars=[...part];return chars.map((char,index)=>{const body=/['’]/.test(char)?"['’]?":char==='.'?'\\.?':letter(char);return index&&words.length===1&&isLetter(char)&&isLetter(chars[index-1])?SEPARATOR+body:body;}).join('');};
 return words.map(word).join(SEPARATOR);
}
export function brandList(env){
 const extra=typeof env?.AI_BLOCKED_BRANDS==='string'?env.AI_BLOCKED_BRANDS.split(',').map(item=>item.trim()).filter(item=>item.length>=2&&item.length<=60&&!/[\u0000-\u001f]/.test(item)).slice(0,100):[];
 return [...new Set([...BLOCKED_BRANDS,...extra])];
}
// Short all-capital acronyms (NAPA, IAA, LKQ) match standalone in any letter case. Acronyms that are also an
// ordinary capitalized word (the Napa valley) keep only their capitalized-word spelling intact.
const ACRONYM_WORDS = Object.freeze(['NAPA']);
const keepWord = match => ACRONYM_WORDS.some(name => match === name[0] + name.slice(1).toLowerCase());
function brandPatterns(env){
 const names=brandList(env).sort((a,b)=>b.length-a.length),acronym=name=>/^[A-Z0-9]{2,5}$/.test(name);
 const edge=(body,flags)=>new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?:\\.(?:com|net))?(?![\\p{L}\\p{N}])`,flags);
 const patterns=[];
 const words=names.filter(name=>!acronym(name));if(words.length)patterns.push(edge(words.map(escape).join('|'),'giu'));
 const acronyms=names.filter(acronym);
 if(acronyms.length)patterns.push(edge(acronyms.map(escape).join('|'),'giu'));
 return patterns;
}
/** Text as matched: NFKC-folded (full-width and compatibility letters) with invisible format characters removed. */
function normalized(value){return value.normalize('NFKC').replace(/\p{Cf}/gu,'');}
function cleanText(patterns,value,count){
 if(typeof value!=='string'||!value)return value;
 const folded=normalized(value);let removed=0;
 const output=patterns.reduce((text,pattern)=>text.replace(pattern,match=>{if(keepWord(match))return match;removed++;return REMOVED;}),folded);
 if(!removed)return value; // unchanged text keeps its original characters
 count(removed);return output;
}
/** Removes outside company names from a validated reply. Returns the filtered result and
 * how many names were removed; callers log a policy event when the count is nonzero. */
export function brandFilter(env,result){
 const patterns=brandPatterns(env);let removed=0;
 const clean=value=>cleanText(patterns,value,n=>{removed+=n;});
 const output={...result,reply:clean(result.reply)};
 if(result.emailDraft)output.emailDraft={subject:clean(result.emailDraft.subject),body:clean(result.emailDraft.body)};
 return {result:output,removed};
}
/** The same filter for one string of model output (pipeline suggestion cards). */
export function brandClean(env,value){return cleanText(brandPatterns(env),value,()=>{});}
export async function logBrandFilter(env,user,threadId,removed){
 if(!removed||typeof env?.OPS?.prepare!=='function')return false;
 try{await env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'ai_brand_filter','assistant',?,'filtered',?,?)").bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,120),user.role,threadId,JSON.stringify({removed:Math.min(removed,1000)}),new Date().toISOString()).run();return true;}catch{return false;}
}

/* ----------------------------------------------------------- business summary */
async function all(db,sql,params=[]){try{if(typeof db?.prepare!=='function')return null;return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
const count=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:0;};
function month(m){
 if(!m)return null;const money=m.financials;
 return {label:m.label,from:m.startAt,through:m.throughAt,partial:!!m.isPartial,
  sourceOrders:m.source?.available?{...m.source.orders,unpaid:m.source.orders.new}:null,
  manualOrders:m.manual?.available?{total:m.manual.orders.total,unpaidManual:m.manual.orders.unpaid}:null,
  finance:money?.available?{paidOrders:money.margin?.totalPaidOrders??null,grossReceiptsCents:money.grossReceiptsCents,paidRevenueCents:money.paidRevenueCents,refundsCents:money.refundsCents,netReceiptsCents:money.netReceiptsCents,knownCostMarginCents:money.margin?.available?money.margin.amountCents:null}:{available:false,reason:String(money?.reason||'Financial totals are unavailable.').slice(0,200)}};
}
/** Business-wide aggregates for the Main AI. Admin only; each part is independent and
 * reported as null when its storage is unavailable, never as zero. */
export async function businessSummary(env,user,{now=Date.now()}={}){
 if(rank(user)<4)return null;
 const today=businessDayStart(now);
 let metrics=null;try{metrics=await getDashboardMetrics(env,user,{period:'this_month',now});}catch{metrics=null;}
 const [stages,queues,agents,prechecks]=await Promise.all([
  all(env.OPS,'SELECT module,stage,count(*) AS n FROM ops_record_stages GROUP BY module,stage ORDER BY module,stage LIMIT 60'),
  all(env.OPS,"SELECT team,status,count(*) AS n FROM ops_handoff_steps WHERE status IN ('queued','assigned') GROUP BY team,status ORDER BY team,status LIMIT 40"),
  all(env.OPS,"SELECT actor_name,actor_role,count(*) AS n FROM events WHERE datetime(created_at)>=datetime(?) AND actor_id<>'' AND actor_role IN ('sales','staff','manager','admin') GROUP BY actor_id,actor_name,actor_role ORDER BY n DESC LIMIT 15",[today]),
  all(env.OPS,'SELECT outcome,count(*) AS n FROM ops_stage_prechecks WHERE datetime(created_at)>=datetime(?) GROUP BY outcome',[today]),
 ]);
 return {asOf:new Date(now).toISOString(),businessDayStart:today,currency:'USD',
  thisMonth:metrics?month(metrics.current):null,lastMonth:metrics?month(metrics.previous):null,
  pipelineStages:stages&&stages.map(row=>({module:String(row.module).slice(0,20),stage:String(row.stage).slice(0,40),count:count(row.n)})),
  handoffQueues:queues&&queues.map(row=>({team:String(row.team).slice(0,20),status:String(row.status).slice(0,20),count:count(row.n)})),
  agentActivityToday:agents&&agents.map(row=>({agent:String(row.actor_name||'Team member').replace(/[^\p{L}\p{N} .'-]/gu,'').slice(0,60)||'Team member',role:String(row.actor_role).slice(0,10),actions:count(row.n)})),
  stageChecksToday:prechecks&&Object.fromEntries(prechecks.map(row=>[String(row.outcome).slice(0,10),count(row.n)])),
  notice:'Aggregates only. No customer names, contact details, card data, VIN or ZIP values are included.'};
}
/** Counts of the signed-in user's own assigned work for a team assistant. */
export async function myWorkSummary(env,user){
 const [records,steps]=await Promise.all([
  all(env.OPS,'SELECT module,status,count(*) AS n FROM record_state WHERE assigned_to=? GROUP BY module,status ORDER BY module,status LIMIT 40',[user.id]),
  all(env.OPS,"SELECT team,status,count(*) AS n FROM ops_handoff_steps WHERE assigned_to=? AND status IN ('queued','assigned') GROUP BY team,status LIMIT 20",[user.id]),
 ]);
 if(!records&&!steps)return null;
 return {assignedRecords:records&&records.map(row=>({module:String(row.module).slice(0,20),status:String(row.status).slice(0,40),count:count(row.n)})),openHandoffSteps:steps&&steps.map(row=>({team:String(row.team).slice(0,20),status:String(row.status).slice(0,20),count:count(row.n)}))};
}
