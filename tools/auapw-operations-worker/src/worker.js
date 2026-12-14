import { withMemberAccess, assistantAllowed, requireAssistant, workControls, saveWorkLimit, saveMemberAccess, getAgentResults } from './team-controls.js';
import { clerkSession } from './clerk-auth.js';
import { UI_HTML } from './ui.js';
import { getSession, login, loginTotp, loginKey, logout, assertPortalOrigin } from './staging-auth.js';
import { MODULES, ROLE_RANK, rank, requireRank, moduleFor, metaModules, listRecords, readRecord, assertManualSnapshot, relatedRecords, recordActivity, staffList, applyAction, event, eventStatement, rows, one, run, policy, activityList, reports, overview, fail } from './data.js';
import { TEAMS, enqueueJob, processJobs, listJobs, getJob, getAIHealth, MANUAL_JOB_SCOPE_SQL } from './ai.js';
import { searchKnowledge, getKnowledgeArticle, listKnowledgeDocuments, getKnowledgeDocument, getKnowledgeHistory, mutateKnowledge, knowledgeMeta } from './knowledge.js';
import { createManualRecord, getManualRecordReceipt, isManualRecordId } from './manual-records.js';
import { supportReviewsMeta, listSupportReviews, mutateSupportReviews, scheduledSupportReviews, assignSupportReviews } from './support-reviews.js';
import { reviewsMeta, getReviewsWorkspace, getReviewConfiguration, mutateReviews, getPublicReviewLinks, pruneReviewCache } from './reviews.js';
import { renderPublicReviewPage, renderPublicContactPage } from './review-links-page.js';
import { commsMeta, commsStatus, gmailConnectStart, gmailConnectFinish, gmailDisconnect, gmailThread, gmailMessage, gmailAttachment, gmailSend, justcallActivity, justcallMonitor, justcallSendText, GMAIL_STATE_COOKIE, GMAIL_CALLBACK_PATH } from './comms.js';
import { listPartPrices, mutatePartPrice } from './part-prices.js';
import { contactBadgesMeta, listContactBadges, saveContactBadge, getPublicContactBadges } from './contact-badges.js';
import { SOURCE_COLUMNS } from './schema.js';
import { createTeamUser, getUserCreationReceipt, userManagementMeta } from './team-users.js';
import { listInvites, createInvite, resendInvite, revokeInvite, checkInvite, acceptInvite } from './invites.js';
import { listTeamChat, listTeamMessages, postTeamMessage, markTeamChannelRead, getNotifications, markNotificationsSeen } from './team-chat.js';
import { orderDeskMeta, listOrderDesk, getOrderDeskOrder, saveOrderWorksheet, saveOrderCase, listDncYards, saveDncYard, getOrderPortal, orderPortalSummary } from './order-desk.js';
import { financeAccess, financeSummary, listInvoices, getInvoice, createInvoice, sendInvoice, recordPayment, voidInvoice, listEmail, sendCrmEmail } from './finance.js';
import { renderInvitePage } from './invite-page.js';
import { listDialerAccess, saveDialerAccess, suggestInvite } from './access-plan.js';
import { getTeamActivity } from './team-activity.js';
import { emailConfigured } from './mailer.js';
import { chatMeta, listChatThreads, getChatThread, getChatReceipt, sendChatMessage, searchChatRecords } from './chat.js';
import { getDashboardMetrics, getOrderCosts, saveOrderCosts, getCostRequest } from './dashboard-metrics.js';
import { workRoutingMeta, getWorkAvailability, getAvailabilityRequest, setWorkAvailability, heartbeatWorkAvailability, assignAvailableWork, getTeamPresence } from './work-routing.js';
import { getCrmWorkspace, getCommunicationSettings, saveCommunicationSettings, mutateCrmFollowup, getCrmRequest } from './crm.js';
import { oversightMeta, getMyWork, getTeamOverview, getTeamSettings, saveTeamSettings, listWorkRules, mutateWorkRule, getAlerts } from './oversight.js';
import { inventoryMeta, getInventoryMakes, getInventoryModels, listInventoryParts, getInventoryProduct, saveInventoryProduct, getInventoryQueue, publishInventoryChanges, refreshInventoryIndex, continueInventoryIndex } from './inventory.js';
import { pipelineMeta, getPipelineRecord, previewPrecheck, mutatePipeline, savePipelineTags, requestSuggestion, mutateTagOptions, listStageRequests, decideStageRequest, getSalesHelp, getLeadBoard, linkScheduledSuggestion, startPaidOrderChains, assignQueuedSteps } from './pipeline.js';
import { assertCollaborationAccess, getRecordCollaboration, recordActivityInsights, mutateRecordCollaboration, getCollaborationReceipt, listHandoffs, getDepartmentSettings, saveDepartmentSettings, assignAvailableHandoffs } from './record-collaboration.js';
import { handleLogisticsApi } from './logistics.js';
import { handleTeamDashboardsApi, teamDashboardsMeta } from './team-dashboards.js';
import { backdropResponse } from './backdrops.js';
import { handleOwnerAlertsApi, ownerAlertsMeta, runOwnerAlertCron, onPrecheckRecorded, recordShiftReport } from './owner-alerts.js';
import { handleOwnerDailyApi, ownerVoiceBriefing, runOwnerDailyCron, VOICE_PATH } from './owner-daily.js';
import { saveAssistantName } from './assistant-scope.js';
import { handleBillingApi } from './billing-routes.js';
import { handleBillingPublic, handleGatewayWebhook } from './billing.js';
import { GATEWAY_PAGE_ORIGINS } from './payment-gateways.js';

export const BUILD = '2026.11.29-cloudflare.3';
const SECURITY = {
 'cache-control':'no-store', 'x-content-type-options':'nosniff',
 'x-frame-options':'DENY','referrer-policy':'no-referrer',
 'permissions-policy':'camera=(),microphone=(self),geolocation=()',
 'strict-transport-security':'max-age=31536000; includeSubDomains',
 'x-robots-tag':'noindex, nofollow, noarchive',
};
// The CRM page itself may also hand the microphone to the embedded JustCall dialer (Gmail & JustCall page). Every other response keeps SECURITY's self-only rule.
const JUSTCALL_PAGE_PERMISSIONS='camera=(),microphone=(self "https://app.justcall.io"),geolocation=()';
const CSRF_COOKIE='__Host-auapw_ops_csrf';
const RECORD_PORTALS=Object.freeze({sales:'Sales agent',invoice:'Invoice',customer:'Customer & support',fulfilment:'Buying & shipping'});
function cookies(request){const result={};for(const s of (request.headers.get('cookie')||'').split(';')){const i=s.indexOf('=');if(i>0)result[s.slice(0,i).trim()]=s.slice(i+1).trim();}return result;}
function token(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');}
function safeEqual(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length!==64||b.length!==64)return false;let d=0;for(let i=0;i<64;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
function csrf(request,headers){let value=cookies(request)[CSRF_COOKIE];if(!/^[a-f0-9]{64}$/.test(value||'')){value=token();headers.append('set-cookie',`${CSRF_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`);}return value;}
function checkMutation(request){assertPortalOrigin(request);if(!safeEqual(request.headers.get('x-csrf-token'),cookies(request)[CSRF_COOKIE]))fail('Refresh the page and try again. The security token is missing or expired.',403);}
function mergeHeaders(target,source){for(const [k,v] of source||[]){if(k==='set-cookie')continue;target.set(k,v);}for(const v of source?.getSetCookie?.()||[]){target.append('set-cookie',v);}if(source&&!source.getSetCookie&&source.get('set-cookie'))target.append('set-cookie',source.get('set-cookie'));}
function json(value,status=200,headers=new Headers()){const h=new Headers(SECURITY);mergeHeaders(h,headers);h.set('content-type','application/json; charset=utf-8');return new Response(JSON.stringify(value),{status,headers:h});}
// Sign-in and sign-out show up in Team activity. Never blocks the sign-in itself.
async function recordSignIn(env,user,action){try{await env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,?,'session','','completed','',?)").bind(crypto.randomUUID(),String(user.id).slice(0,200),String(user.name||'').slice(0,200),String(user.role||''),action,new Date().toISOString()).run();}catch{}}
function requireJson(request,label){if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(`Send a JSON ${label}.`,415);}
async function body(request,maxBytes=20000){if(Number(request.headers.get('content-length'))>maxBytes)fail('Request is too large.',413);let text='',size=0;const reader=request.body?.getReader();if(!reader)return {};const decoder=new TextDecoder();for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();fail('Request is too large.',413);}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();try{const parsed=JSON.parse(text||'{}');if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')throw 0;return parsed;}catch{fail('Enter valid request data.');}}
function teamFor(key,user){const t=TEAMS.find(x=>x.key===key);if(!t)fail('Assistant team not found.',404);const min=typeof t.minRole==='number'?t.minRole:(ROLE_RANK[t.minRole]||1);requireRank(user,min);return t;}
function visibleJob(job,user){if(!job)return false;const m=MODULES.find(x=>x.key===job.module);if(!m||rank(user)<m.min)return false;return rank(user)>=3||job.owner_id===user.id||job.ownerId===user.id;}
async function dispatchJob(env,id){if(env.AI_QUEUE){await env.AI_QUEUE.send({jobId:id},{contentType:'json'});return true;}return false;}
async function dispatchWorkRouting(env,ctx,{limit=2}={}){const task=assignAvailableWork(env,{limit}).catch(()=>console.error(JSON.stringify({event:'work_routing_unavailable'})));if(typeof ctx?.waitUntil==='function')ctx.waitUntil(task);else await task;}
async function dispatchDepartmentRouting(env){if(typeof env.AI_QUEUE?.send==='function')await env.AI_QUEUE.send({kind:'department-routing'},{contentType:'json'});}
async function visibleCurrentJob(env,job,user){
 if(!visibleJob(job,user))return false;
 const id=job.record_id||job.recordId;
 if(!isManualRecordId(id))return true;
 try{await readRecord(env,user,job.module,id);return true;}catch(error){if([403,404].includes(error.status))return false;throw error;}
}
function jobFilters(user){return {ownerId:rank(user)<3?user.id:undefined,manualScopeUserId:rank(user)<3?user.id:undefined,allowedModules:MODULES.filter(m=>rank(user)>=m.min).map(m=>m.key),viewer:user};}
async function authUser(env,request,headers){const session=request.headers.has('authorization')?await clerkSession(env,request):await getSession(env,request);mergeHeaders(headers,session.headers);const s=session.data||{};if(!s.user||rank(s.user)<1)return {user:null,session:s};if(s.mustChangePassword||s.mustEnrolTotp)return {user:null,session:s,setupRequired:true};return {user:s.user,session:s};}
function liveSessionVerifier(env,request){return async()=>{const current=await authUser(env,request,new Headers());return current.user;};}
async function queueForRecord(env,user,key,id,record,activity,instruction='',teamKey,automatic=true){
 await requireAssistant(user);
 const m=moduleFor(key,user),team=teamFor(teamKey||m.team,user);const p=await policy(env);
 if(!p.enabled)fail('Assistant automation is paused. An administrator can enable it in Settings.',409);
 return enqueueJob(env,{team:team.key,module:key,recordId:id,user,record,activity,instruction,automatic});
}
async function probeSchema(db,tables){
 if(typeof db?.prepare!=='function')return {ready:false,state:'missing_binding'};
 const checks=Object.entries(tables).map(([table,fields],index)=>`EXISTS(SELECT ${fields.map(field=>'"'+table+'"."'+field+'"').join(',')} FROM "${table}" LIMIT 0) AS check_${index}`);
 try{await rows(db,'SELECT '+checks.join(',')+' LIMIT 0');return {ready:true,state:'ready'};}catch{return {ready:false,state:'storage_unavailable'};}
}
async function settingsView(env,user){
 const checkedAt=new Date().toISOString();
 const sourceTables=Object.fromEntries(MODULES.map(module=>[module.table,SOURCE_COLUMNS[module.table].map(column=>column.key)]));
 const [history,automationRead,health,source,core,manual,knowledge,reviews,chat,costs,routing,crm,collaboration]=await Promise.allSettled([
  rows(env.OPS,'SELECT id,status,details,created_at FROM deploy_checks ORDER BY created_at DESC LIMIT 10'),policy(env),getAIHealth(env),probeSchema(env.READ,sourceTables),
  probeSchema(env.OPS,{events:['id','actor_id','module','record_id','detail'],record_state:['module','record_id','status','assigned_to','updated_at'],settings:['key','value'],ai_jobs:['id','status','lease_token','lease_expires_at'],ai_daily_usage:['day','attempts']}),
  probeSchema(env.OPS,{ops_manual_records:['id','module','request_id','payload_hash','record_json','items_json','receipt_json']}),
  probeSchema(env.OPS,{ops_knowledge_articles:['id','draft_json','published_json','revision'],ops_knowledge_events:['id','article_id','response_json','next_version']}),
  probeSchema(env.OPS,{ops_review_connections:['provider','revision','config_json'],ops_review_events:['id','next_version','response_json'],ops_review_runs:['id','status','config_revision'],ops_review_cache:['provider','config_revision','expires_at']}),
  probeSchema(env.OPS,{portal_chat_threads:['id','owner_id','owner_role','authentication_mode','provider','context_module','context_record_id'],portal_chat_turns:['request_id','thread_id','status','result_json','sources_json','context_version']}),
  probeSchema(env.OPS,{ops_order_costs:['order_id','purchase_cents','shipping_cents','other_cents','revision'],ops_order_cost_events:['request_id','actor_id','payload_hash','receipt_json']}),
  probeSchema(env.OPS,{ops_work_routing_config:['id','enabled','activated_at'],ops_work_availability:['user_id','available','revision','lease_expires_at'],ops_work_availability_requests:['request_id','actor_id','receipt_json'],ops_work_assignments:['id','record_id','assigned_to','sequence'],ops_work_routing_cursors:['stream','after_jd','after_id','revision','cycle_until'],ops_staff_presence:['user_id','user_role','heartbeat_at','lease_expires_at'],ops_department_members:['user_id','department']}),
  probeSchema(env.OPS,{ops_crm_followups:['id','module','record_id','due_at','status','revision'],ops_communication_preferences:['user_id','preferences_json','revision'],ops_crm_requests:['request_id','actor_id','payload_hash','receipt_json']}),
  probeSchema(env.OPS,{ops_department_config:['id','revision','last_sequence'],ops_department_members:['user_id','department','last_assigned_sequence'],ops_deal_handoffs:['id','module','record_id','department','assigned_to','revision'],ops_record_attribution:['module','record_id','platform','revision'],ops_record_messages:['id','module','record_id','body','request_id'],ops_collaboration_requests:['request_id','actor_id','kind','payload_hash','response_json']})
 ]);
 const ready=result=>result.status==='fulfilled'&&result.value.ready===true;
 const automation=automationRead.status==='fulfilled'?automationRead.value:{enabled:false,onOpen:false,maxPerRun:1,maxPerDay:1,configurationReady:false,intervalMinutes:15,externalActions:false};
 const binding=typeof env.AI?.run==='function',ai=health.status==='fulfilled'?health.value:{binding,available:false,inferenceVerified:false,database:false,externalActions:false};
 const notice=!ready(core)?'Operations storage could not be verified. Controls are read-only until the connection and required schema are restored.':!automation.configurationReady?'Automation settings are missing or invalid. Processing is paused. An administrator can review and save controls to restore the configuration.':undefined;
 const integration=(name,available,detail,missing)=>({name,status:available?'connected':'not connected',detail:available?detail:missing,lastChecked:checkedAt});
 return {readOnly:rank(user)<4||!ready(core),automation,policies:automation,ai:rank(user)>=3?ai:{binding:ai.binding,inferenceVerified:ai.inferenceVerified},notice,checkedAt,
  integrations:[
   integration('Staging records',ready(source),'The current source tables and indexed fields are reachable. No customer records were read for this check.','The source binding or required source schema is unavailable. Record lists may not load.'),
   integration('Existing sign-in',true,'Your current session was verified by the existing authentication service.',''),
   {name:'Popat AI service',status:!binding?'not connected':!ready(core)?'storage unavailable':ai.inferenceVerified?'verified':'configured',detail:!binding?'The assistant binding is missing. No live model request was made.':ai.inferenceVerified?`A successful analysis is recorded${ai.lastSuccessfulRun?' at '+ai.lastSuccessfulRun:''}. No model request was made by this check.`:'The assistant binding is present; a successful analysis has not been verified. No model request was made by this check.',lastChecked:checkedAt},
   integration('Activity & job storage',ready(core),'Required workflow, audit, policy and assistant-job tables are reachable.','The operations binding or required workflow/job schema is unavailable.'),
   integration('Assistant queue',typeof env.AI_QUEUE?.send==='function','The durable queue binding is present. Delivery was not triggered by this check.','The durable queue binding is missing. Queue delivery has not been verified.'),
   integration('Manual entry storage',ready(core)&&ready(manual),'Manual lead/order storage and receipt fields are reachable.','Manual entry storage or its workflow dependencies are unavailable.'),
   integration('Knowledge storage',ready(knowledge),'Managed draft, published-content and revision fields are reachable.','Managed knowledge storage is unavailable. Apply or repair its reviewed operations schema.'),
   integration('Personal assistant conversations',ready(chat),'Private conversation and request-recovery storage is ready.','Conversation storage is unavailable. Apply or repair its reviewed operations schema.'),
   integration('Monthly order margin',ready(costs),'Actual order-cost and revision storage is ready. Unknown costs remain excluded from margin.','Actual-cost storage is unavailable. Revenue and order counts retain their separate availability.'),
   integration('Work availability and assignment',ready(routing),'Availability, presence and assignment history storage is ready. Individual Sales and Staff can opt in from their dashboard.','Availability and automatic assignment storage is unavailable.'),
   integration('CRM follow-ups and preferences',ready(crm),'Record-bound follow-ups and personal communication preferences are ready. Open My CRM or Calls & email.','CRM follow-up and communication preference storage is unavailable.'),
   integration('Buying, Support & internal conversations',ready(collaboration),'Department queues, current membership, record messages and source-attribution storage are ready.','Team-work storage is unavailable. Apply or repair the reviewed collaboration schema.'),
   {name:'JustCall dialer',status:'setup available',detail:'Calls & email opens the official JustCall dialer for a user-reviewed number. Sign in to JustCall to place the call. Call-history API sync is not connected.',lastChecked:checkedAt},
   {name:'Email workspace',status:emailConfigured(env)?'configured':'setup available',detail:emailConfigured(env)?'Server email is connected: invitations, invoices and Email & calls messages are sent from the portal and kept per contact. Replies arrive in your normal inbox; inbox sync is not connected.':'Email & calls, invitations and invoices save each message and open it in your own email app. Add the RESEND_API_KEY and CRM_EMAIL_FROM secrets on this worker to send directly from the portal.',lastChecked:checkedAt},
   {name:'Customer messaging',status:'not connected',detail:'No automatic external messages are sent.'},
   {name:'Public reviews',status:ready(reviews)?'setup available':'storage unavailable',detail:ready(reviews)?'Review configuration, history and cache tables are reachable. Open Reviews to check provider credentials and saved listing status.':'Review connection storage is unavailable. Apply or repair its reviewed operations schema.',lastChecked:checkedAt}
  ],checks:rank(user)>=3&&history.status==='fulfilled'?history.value:[],configuration:{sourceReady:ready(source),operationsReady:ready(core),manualReady:ready(core)&&ready(manual),knowledgeReady:ready(knowledge),reviewsReady:ready(reviews),chatReady:ready(chat),costsReady:ready(costs),routingReady:ready(routing),crmReady:ready(crm),collaborationReady:ready(collaboration),automationReady:automation.configurationReady,queueBinding:typeof env.AI_QUEUE?.send==='function'},sourceMutations:false,externalActions:false,identityMode:user.email==='break-glass@local'?'shared admin key':'individual account'};
}
async function handleApi(request,env,ctx,url){
 const path=url.pathname,headers=new Headers();
 if(path==='/api/review-links'&&request.method==='GET')return json(await getPublicReviewLinks(env),200,headers);
 if(path==='/api/invites/check'||path==='/api/invites/accept'){
  if(request.method!=='POST')return json({error:'Open the invitation link from your email.'},405,headers);
  assertPortalOrigin(request);if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON request.',415);
  const input=await body(request,2048);return json(path==='/api/invites/check'?await checkInvite(env,input):await acceptInvite(env,input),200,headers);
 }
 if(path==='/api/session'&&request.method==='GET'){
  const auth=await authUser(env,request,headers);const c=csrf(request,headers);
  if(auth.setupRequired)return json({error:'Complete your required password or two-factor setup in the original admin.',setupRequired:true,setupUrl:'https://auapw-staging.jolly-poetry-b8b3.workers.dev/admin/security'},403,headers);
  if(!auth.user)return json({error:'Sign in to open the admin portal.',authMode:auth.session.authMode||'password',csrf:c},401,headers);
  return json({user:auth.user,csrf:c,build:BUILD,identityMode:auth.user.email==='break-glass@local'?'shared admin key':'individual account'},200,headers);
 }
 if(path==='/api/login'&&request.method==='POST'){
  assertPortalOrigin(request);const input=await body(request);let response;
  if(input.key!==undefined){if(typeof input.key!=='string'||input.key.length<1||input.key.length>500)fail('Enter your existing admin access key.');response=await loginKey(env,request,{key:input.key});}
  else if(input.challenge){if(typeof input.challenge!=='string'||typeof input.code!=='string')fail('Enter the authenticator or recovery code.');response=await loginTotp(env,request,{challenge:input.challenge,code:input.code});}
  else {if(typeof input.email!=='string'||typeof input.password!=='string'||input.email.length>254||input.password.length>200)fail('Enter your staff email and password.');response=await login(env,request,{email:input.email.trim(),password:input.password});}
  mergeHeaders(headers,response.headers);const result=response.data||{};csrf(request,headers);
  if(result.ok){let who=result.user?.id?result.user:null;if(!who&&typeof input.email==='string')who=await env.IDENTITY?.prepare?.('SELECT id,name,role FROM users WHERE lower(trim(email))=? LIMIT 1').bind(input.email.trim().toLowerCase()).first().catch(()=>null);if(!who&&input.key!==undefined)who={id:'break-glass',name:'Shared admin key',role:'admin'};if(who?.id)await recordSignIn(env,who,'user_signed_in');}
  return json(result,result.ok||result.needTotp?200:401,headers);
 }
 const auth=await authUser(env,request,headers);if(!auth.user)return json({error:auth.setupRequired?'Required security setup is incomplete.':'Your session has expired. Please sign in.',setupRequired:!!auth.setupRequired,setupUrl:auth.setupRequired?'https://auapw-staging.jolly-poetry-b8b3.workers.dev/admin/security':undefined},auth.setupRequired?403:401,headers);
 if(!['GET','HEAD'].includes(request.method))checkMutation(request);const user=withMemberAccess(env,auth.user);
 if(path==='/api/work/team-presence'){requireRank(user,4);if(request.method!=='GET')return json({error:'Team presence is read-only.'},405,headers);return json(await getTeamPresence(env,user),200,headers);}
 if(path==='/api/work/availability'){
  if(request.method==='GET')return json(await getWorkAvailability(env,user),200,headers);
  if(request.method!=='POST')return json({error:'Use the availability switch to update your preference.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON availability request.',415);
  const result=await setWorkAvailability(env,user,await body(request,4096),{verifySession:liveSessionVerifier(env,request)});
  await dispatchWorkRouting(env,ctx);await dispatchDepartmentRouting(env);return json(result,200,headers);
 }
 const availabilityReceipt=path.match(/^\/api\/work\/availability\/requests\/([a-f0-9-]+)$/i);
 if(availabilityReceipt){if(request.method!=='GET')return json({error:'Availability receipts are read-only.'},405,headers);return json(await getAvailabilityRequest(env,user,availabilityReceipt[1]),200,headers);}
 if(path==='/api/work/heartbeat'){
  if(request.method!=='POST')return json({error:'Presence updates require a signed-in session.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON presence update.',415);
  const input=await body(request,1024);if(Object.keys(input).length)fail('Presence updates cannot change availability or account details.');
  const result=await heartbeatWorkAvailability(env,user,{verifySession:liveSessionVerifier(env,request)});
  if(result.available){await dispatchWorkRouting(env,ctx);await dispatchDepartmentRouting(env);}return json(result,200,headers);
 }
 if(path==='/api/alerts'){if(request.method!=='GET')return json({error:'Alerts are read-only.'},405,headers);return json(await getAlerts(env,user,url.searchParams.get('since')),200,headers);}
 if(path==='/api/oversight/me'){if(request.method!=='GET')return json({error:'My work is read-only.'},405,headers);return json(await getMyWork(env,user),200,headers);}
 if(path==='/api/oversight/team'){if(request.method!=='GET')return json({error:'Team work is read-only.'},405,headers);const team=await getTeamOverview(env,user),controls=await workControls(env,team.agents.map(agent=>agent.id));return json({...team,controls:{ready:controls.ready,canSetAccess:rank(user)>=4},agents:team.agents.map(agent=>({...agent,control:controls.byUser.get(agent.id)}))},200,headers);}
 const agentResults=path.match(/^\/api\/oversight\/results\/([^/]{1,200})$/);
 if(agentResults){if(request.method!=='GET')return json({error:'Results are read-only.'},405,headers);return json(await getAgentResults(env,user,decodeURIComponent(agentResults[1])),200,headers);}
 if(path==='/api/oversight/limits'||path==='/api/oversight/access'){
  if(request.method!=='POST')return json({error:'Save with POST.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON request.',415);
  const input=await body(request,2048),options={verifySession:liveSessionVerifier(env,request)};
  return json(path==='/api/oversight/limits'?await saveWorkLimit(env,user,input,options):await saveMemberAccess(env,user,input,options),200,headers);
 }
 if(path==='/api/oversight/teams'){
  if(request.method==='GET')return json(await getTeamSettings(env,user),200,headers);
  if(request.method!=='POST')return json({error:'Use the team assignment form to save changes.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON team assignment request.',415);
  return json(await saveTeamSettings(env,user,await body(request,65536),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path==='/api/oversight/rules'){
  if(request.method==='GET')return json(await listWorkRules(env,user),200,headers);
  if(request.method!=='POST')return json({error:'Use the work rules form to save changes.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON work rule request.',415);
  return json(await mutateWorkRule(env,user,await body(request,8192),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path.startsWith('/api/team-dashboards')){const handled=await handleTeamDashboardsApi(request,env,user,url,{json,headers});if(handled)return handled;}
 if(path.startsWith('/api/logistics/')){const handled=await handleLogisticsApi(request,env,user,url,{json,body,headers,verifySession:liveSessionVerifier(env,request)});if(handled)return handled;}
 if(path.startsWith('/api/owner/daily')){const handled=await handleOwnerDailyApi(request,env,user,url,{json,body,headers,verifySession:liveSessionVerifier(env,request)});if(handled)return handled;}
 if(path.startsWith('/api/billing/')||path.startsWith('/api/books/')||path.startsWith('/api/compliance/')){const handled=await handleBillingApi(request,env,user,url,{json,body,headers});if(handled)return handled;}
 if(path.startsWith('/api/owner/')){const handled=await handleOwnerAlertsApi(request,env,user,url,{json,body,headers,verifySession:liveSessionVerifier(env,request)});if(handled)return handled;}
 if(path.startsWith('/api/inventory/')){
  const readOnly=message=>json({error:message},405,headers);
  const jsonOnly=label=>{if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail(`Send a JSON ${label}.`,415);};
  if(path==='/api/inventory/makes'){if(request.method!=='GET')return readOnly('Inventory browsing is read-only.');return json(await getInventoryMakes(env,user),200,headers);}
  if(path==='/api/inventory/models'){if(request.method!=='GET')return readOnly('Inventory browsing is read-only.');return json(await getInventoryModels(env,user,url.searchParams),200,headers);}
  if(path==='/api/inventory/parts'){if(request.method!=='GET')return readOnly('Inventory browsing is read-only.');return json(await listInventoryParts(env,user,url.searchParams),200,headers);}
  if(path==='/api/inventory/queue'){if(request.method!=='GET')return readOnly('Use Publish to website to request a publish.');return json(await getInventoryQueue(env,user),200,headers);}
  if(path==='/api/inventory/edits'){if(request.method!=='POST')return readOnly('Use the product editor to save changes.');jsonOnly('product edit');return json(await saveInventoryProduct(env,user,await body(request,65536),{verifySession:liveSessionVerifier(env,request)}),200,headers);}
  if(path==='/api/inventory/index'){if(request.method!=='POST')return readOnly('Use Refresh index to rebuild the browse index.');jsonOnly('index request');{const result=await refreshInventoryIndex(env,user,await body(request,2048),{verifySession:liveSessionVerifier(env,request)});if(!result.done){const kick=kickInventoryIndex(env).catch(()=>{});if(typeof ctx?.waitUntil==='function')ctx.waitUntil(kick);else await kick;}return json(result,200,headers);}}
  if(path==='/api/inventory/publish'){if(request.method!=='POST')return readOnly('Use Publish to website to request a publish.');jsonOnly('publish request');return json(await publishInventoryChanges(env,user,await body(request,2048),{verifySession:liveSessionVerifier(env,request)}),200,headers);}
  const inventoryProduct=path.match(/^\/api\/inventory\/products\/([^/]+)$/);
  if(inventoryProduct){if(request.method!=='GET')return readOnly('Product reads use GET. Save changes through the product editor.');let id;try{id=decodeURIComponent(inventoryProduct[1]);}catch{fail('Choose a valid product reference.');}return json(await getInventoryProduct(env,user,id),200,headers);}
  return json({error:'Not found.'},404,headers);
 }
 if(path==='/api/pipeline/actions'){
  if(request.method!=='POST')return json({error:'Use the record pipeline controls to change a stage.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON pipeline request.',415);
  const result=await mutatePipeline(env,user,await body(request,4096),{verifySession:liveSessionVerifier(env,request)});
  // A warned or blocked move may complete a 3-warning escalation; it never delays or fails the response.
  if(['warning','block'].includes(result?.precheck?.outcome)){const task=onPrecheckRecorded(env,user).catch(()=>console.error(JSON.stringify({event:'owner_escalation_check_failed'})));if(typeof ctx?.waitUntil==='function')ctx.waitUntil(task);else await task;}
  return json(result,result.applied===false?(result.approval?202:409):200,headers);
 }
 if(path==='/api/part-prices'){
  if(request.method==='GET')return json(await listPartPrices(env,user,url.searchParams.get('module'),url.searchParams.get('recordId')),200,headers);
  if(request.method!=='POST')return json({error:'Use the price form.'},405,headers);requireJson(request,'part price');
  return json(await mutatePartPrice(env,user,await body(request,4096)),200,headers);
 }
 if(path==='/api/pipeline/tag-options'){
  if(request.method!=='POST')return json({error:'Use the New tag button.'},405,headers);requireJson(request,'tag');
  return json(await mutateTagOptions(env,user,await body(request,2048),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path==='/api/pipeline/tags'){
  if(request.method!=='POST')return json({error:'Use the record tags to save changes.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON tag request.',415);
  return json(await savePipelineTags(env,user,await body(request,4096),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path==='/api/pipeline/board'){if(request.method!=='GET')return json({error:'The leads board is read with GET.'},405,headers);return json(await getLeadBoard(env,user,{scope:url.searchParams.get('scope')||'all'}),200,headers);}
 if(path==='/api/pipeline/approvals'){if(request.method!=='GET')return json({error:'Waiting lead moves are read with GET.'},405,headers);return json(await listStageRequests(env,user),200,headers);}
 const stageApproval=path.match(/^\/api\/pipeline\/approvals\/([a-f0-9-]{36})$/i);
 if(stageApproval){
  if(request.method!=='POST')return json({error:'Approve or decline with POST.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON decision.',415);
  return json(await decideStageRequest(env,user,stageApproval[1],await body(request,1024),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path==='/api/pipeline/suggestions'){
  if(request.method!=='POST')return json({error:'Open a lead or order to request a suggestion.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON suggestion request.',415);
  const result=await requestSuggestion(env,user,await body(request,2048),{verifySession:liveSessionVerifier(env,request)});
  if(result.job){if(result.job.requiresLiveSession){if(result.created&&typeof ctx?.waitUntil==='function')ctx.waitUntil(processJobs(env,{limit:1,jobId:result.job.id,verifySession:liveSessionVerifier(env,request),inferenceTimeoutMs:20000}).catch(()=>console.error(JSON.stringify({event:'pipeline_suggestion_processing_failed'}))));}else if(result.created)await dispatchJob(env,result.job.id);delete result.job;}
  return json(result,200,headers);
 }
 const pipelineRecord=path.match(/^\/api\/pipeline\/records\/(leads|orders)\/([^/]+)(\/precheck|\/help)?$/);
 if(pipelineRecord){
  if(request.method!=='GET')return json({error:'Pipeline record reads use GET.'},405,headers);let id;try{id=decodeURIComponent(pipelineRecord[2]);}catch{fail('Choose a valid record reference.');}
  if(pipelineRecord[3]==='/help')return json(await getSalesHelp(env,user,pipelineRecord[1],id,{question:url.searchParams.get('q')||''}),200,headers);
  if(pipelineRecord[3])return json(await previewPrecheck(env,user,pipelineRecord[1],id,{stage:url.searchParams.get('stage')||undefined,action:url.searchParams.get('action')||'set_stage'}),200,headers);
  return json(await getPipelineRecord(env,user,pipelineRecord[1],id),200,headers);
 }
 if(path==='/api/collaboration/departments'){
  requireRank(user,4);if(request.method==='GET')return json(await getDepartmentSettings(env,user),200,headers);
  if(request.method!=='POST')return json({error:'Use department settings to save membership.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send JSON department settings.',415);
  const result=await saveDepartmentSettings(env,user,await body(request,32768),{verifySession:liveSessionVerifier(env,request)});await dispatchDepartmentRouting(env);return json(result,200,headers);
 }
 if(path==='/api/collaboration/queues'&&request.method==='GET')return json(await listHandoffs(env,user,{department:url.searchParams.get('department')||'all',status:url.searchParams.get('status')||'queued',page:Number(url.searchParams.get('page'))||1}),200,headers);
 const collaborationRecord=path.match(/^\/api\/collaboration\/records\/(leads|orders)\/([^/]+)$/);
 if(collaborationRecord){
  if(request.method!=='GET')return json({error:'Record collaboration reads use GET.'},405,headers);let id;try{id=decodeURIComponent(collaborationRecord[2]);}catch{fail('Choose a valid record reference.');}
  const result=await getRecordCollaboration(env,user,collaborationRecord[1],id);await event(env,user,'record_opened',collaborationRecord[1],id,'opened','Opened internal record collaboration.');result.activity=await recordActivityInsights(env,user,collaborationRecord[1],id);await assertCollaborationAccess(env,user,collaborationRecord[1],id);return json(result,200,headers);
 }
 if(path==='/api/collaboration/actions'){
  if(request.method!=='POST')return json({error:'Use a collaboration form to save this action.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON collaboration request.',415);
  const result=await mutateRecordCollaboration(env,user,await body(request,16384),{verifySession:liveSessionVerifier(env,request)});if(result.kind==='close_deal')await dispatchDepartmentRouting(env);return json(result,200,headers);
 }
 const collaborationReceipt=path.match(/^\/api\/collaboration\/requests\/([a-f0-9-]+)$/i);
 if(collaborationReceipt){if(request.method!=='GET')return json({error:'Collaboration receipts are read-only.'},405,headers);return json(await getCollaborationReceipt(env,user,collaborationReceipt[1]),200,headers);}
 if(path==='/api/crm'&&request.method==='GET')return json(await getCrmWorkspace(env,user,{status:url.searchParams.get('status')||'open',period:url.searchParams.get('period')||'all',page:Number(url.searchParams.get('page'))||1}),200,headers);
 if(path==='/api/crm/settings'){
  if(request.method==='GET')return json(await getCommunicationSettings(env,user),200,headers);
  if(request.method!=='POST')return json({error:'Use Calls & email to save your communication preferences.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send JSON communication preferences.',415);
  return json(await saveCommunicationSettings(env,user,await body(request,16384),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path==='/api/crm/followups'){
  if(request.method!=='POST')return json({error:'Use the CRM follow-up form.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON follow-up request.',415);
  return json(await mutateCrmFollowup(env,user,await body(request,16384),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 const crmReceipt=path.match(/^\/api\/crm\/requests\/([a-f0-9-]+)$/i);
 if(crmReceipt){if(request.method!=='GET')return json({error:'CRM receipts are read-only.'},405,headers);return json(await getCrmRequest(env,user,crmReceipt[1]),200,headers);}
 if(path==='/api/dashboard/metrics'&&request.method==='GET')return json(await getDashboardMetrics(env,user,{period:url.searchParams.get('period')||'this_month'}),200,headers);
 const costPath=path.match(/^\/api\/dashboard\/order-costs\/([^/]+)$/);
 if(costPath){
  requireRank(user,3);let orderId;try{orderId=decodeURIComponent(costPath[1]);}catch{fail('Choose a valid order reference.');}
  if(request.method==='GET')return json(await getOrderCosts(env,user,orderId),200,headers);
  if(request.method!=='POST')return json({error:'Use the order-cost form to save actual costs.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON order-cost request.',415);
  const input=await body(request,16384),current=await liveSessionVerifier(env,request)();
  if(!current||current.id!==user.id||current.role!==user.role)fail('Your account changed before the cost save. Sign in again.',403);
  return json(await saveOrderCosts(env,current,orderId,input,{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 const costReceiptPath=path.match(/^\/api\/dashboard\/cost-requests\/([a-f0-9-]+)$/i);
 if(costReceiptPath&&request.method==='GET'){
  requireRank(user,3);const receipt=await getCostRequest(env,user,costReceiptPath[1]);
  return receipt?json(receipt,200,headers):json({error:'Cost request not found.',code:'COST_REQUEST_NOT_FOUND'},404,headers);
 }
 if(path==='/api/chat/record-lookup'){
  if(request.method!=='POST')return json({error:'Use the private record lookup form.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON record lookup.',415);
  return json(await searchChatRecords(env,user,await body(request,4096),{verifySession:liveSessionVerifier(env,request)}),200,headers);
 }
 if(path==='/api/assistant/name'){
  if(request.method!=='POST')return json({error:'Use the Rename button to name your AI.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send the AI name as JSON.',415);
  return json(await saveAssistantName(env,user,await body(request,1024)),200,headers);
 }
 if(path==='/api/chat/threads'&&request.method==='GET')return json(await listChatThreads(env,user),200,headers);
 if(path==='/api/chat/messages'){
  if(request.method!=='POST')return json({error:'Use the assistant message form.'},405,headers);
  await requireAssistant(user);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON assistant message.',415);
  const result=await sendChatMessage(env,user,await body(request,65536),{verifySession:liveSessionVerifier(env,request)});
  return json(result,result.status==='pending'?202:200,headers);
 }
 const chatRead=path.match(/^\/api\/chat\/(threads|requests)\/([a-f0-9-]+)$/i);
 if(chatRead){
  if(request.method!=='GET')return json({error:'This assistant resource is read-only.'},405,headers);
  const result=chatRead[1]==='threads'?await getChatThread(env,user,chatRead[2]):await getChatReceipt(env,user,chatRead[2]);
  if(!result)return json({error:'Assistant request not found.',code:'CHAT_NOT_FOUND'},404,headers);
  return json(result,200,headers);
 }
 if(path==='/api/invites/suggest'){requireRank(user,4);if(request.method!=='POST')return json({error:'Send with POST.'},405,headers);requireJson(request,'job title');return json(await suggestInvite(env,user,await body(request,1024)),200,headers);}
 if(path==='/api/admin/dialer-access'){requireRank(user,4);if(request.method==='GET')return json(await listDialerAccess(env,user),200,headers);if(request.method!=='POST')return json({error:'Send with POST.'},405,headers);requireJson(request,'dialer switch');return json(await saveDialerAccess(env,user,await body(request,1024)),200,headers);}
 if(path==='/api/invites'){
  requireRank(user,4);if(request.method==='GET')return json(await listInvites(env,user),200,headers);
  if(request.method!=='POST')return json({error:'Use the invite form.'},405,headers);requireJson(request,'invitation');
  return json(await createInvite(env,user,await body(request,4096),{origin:url.origin}),200,headers);
 }
 {const m=path.match(/^\/api\/invites\/([^/]+)\/(resend|revoke)$/);if(m){requireRank(user,4);if(request.method!=='POST')return json({error:'Use the invitation buttons.'},405,headers);
  const id=decodeURIComponent(m[1]);return json(m[2]==='resend'?await resendInvite(env,user,id,{origin:url.origin}):await revokeInvite(env,user,id),200,headers);}}
 if(path==='/api/notifications'){if(request.method!=='GET')return json({error:'Notifications are read-only.'},405,headers);return json(await getNotifications(env,user),200,headers);}
 if(path==='/api/notifications/seen'){if(request.method!=='POST')return json({error:'Open the notifications bell.'},405,headers);return json(await markNotificationsSeen(env,user),200,headers);}
 if(path==='/api/team-chat'){if(request.method!=='GET')return json({error:'Team chat channels are read-only.'},405,headers);return json(await listTeamChat(env,user),200,headers);}
 if(path==='/api/team-chat/messages'){
  if(request.method==='GET')return json(await listTeamMessages(env,user,url.searchParams),200,headers);
  if(request.method!=='POST')return json({error:'Use the team chat composer.'},405,headers);requireJson(request,'team message');
  return json(await postTeamMessage(env,user,await body(request,12288)),200,headers);
 }
 if(path==='/api/comms/status'){if(request.method!=='GET')return json({error:'Use GET.'},405,headers);return json(await commsStatus(env,user,url.origin),200,headers);}
 if(path==='/api/gmail/connect'){if(request.method!=='POST')return json({error:'Use the Connect Gmail button.'},405,headers);const started=await gmailConnectStart(env,user,url.origin);headers.append('set-cookie',`${GMAIL_STATE_COOKIE}=${started.nonce}; Max-Age=600; Path=/; Secure; HttpOnly; SameSite=Lax`);return json({url:started.url},200,headers);}
 if(path==='/api/gmail/disconnect'){if(request.method!=='POST')return json({error:'Use the Disconnect button.'},405,headers);return json(await gmailDisconnect(env,user),200,headers);}
 if(path==='/api/gmail/thread'){if(request.method!=='GET')return json({error:'Use GET.'},405,headers);return json(await gmailThread(env,user,url.searchParams),200,headers);}
 if(path==='/api/gmail/message'){if(request.method!=='GET')return json({error:'Use GET.'},405,headers);return json(await gmailMessage(env,user,url.searchParams.get('id')||''),200,headers);}
 if(path==='/api/gmail/send'){if(request.method!=='POST')return json({error:'Send with POST.'},405,headers);requireJson(request,'email');return json(await gmailSend(env,user,await body(request,6000000)),200,headers);}
 if(path==='/api/gmail/attachment'){if(request.method!=='GET')return json({error:'Use GET.'},405,headers);const file=await gmailAttachment(env,user,url.searchParams);const h=new Headers(SECURITY);mergeHeaders(h,headers);h.set('content-type',file.type);h.set('content-disposition',`attachment; filename="${file.name.replace(/[^\x20-\x7e]/g,'_').replace(/"/g,'')}"; filename*=UTF-8''${encodeURIComponent(file.name)}`);h.set('cache-control','private, no-store');h.set('x-content-type-options','nosniff');h.set('content-security-policy',"default-src 'none'; sandbox");return new Response(file.bytes,{headers:h});}
 if(path==='/api/justcall/monitor'){if(request.method!=='GET')return json({error:'Use GET.'},405,headers);return json(await justcallMonitor(env,user,url.searchParams),200,headers);}
 if(path==='/api/justcall/activity'){if(request.method!=='GET')return json({error:'Use GET.'},405,headers);return json(await justcallActivity(env,user,url.searchParams),200,headers);}
 if(path==='/api/justcall/text'){if(request.method!=='POST')return json({error:'Send with POST.'},405,headers);requireJson(request,'text message');return json(await justcallSendText(env,user,await body(request,8192)),200,headers);}
 if(path==='/api/contact-badges'){if(request.method==='GET')return json(await listContactBadges(env,user),200,headers);if(request.method!=='POST')return json({error:'Use GET or POST.'},405,headers);requireJson(request,'badge');return json(await saveContactBadge(env,user,await body(request,96000)),200,headers);}
 if(path==='/api/order-desk/portal'){if(request.method!=='GET')return json({error:'Use GET to open a team portal.'},405,headers);return json(await getOrderPortal(env,user,url.searchParams),200,headers);}
 if(path==='/api/order-desk/portals'){if(request.method!=='GET')return json({error:'Use GET to list the team portals.'},405,headers);return json(await orderPortalSummary(env,user),200,headers);}
 if(path==='/api/order-desk'){if(request.method!=='GET')return json({error:'Use GET to list the order desk.'},405,headers);return json(await listOrderDesk(env,user,url.searchParams),200,headers);}
 if(path==='/api/order-desk/order'){if(request.method!=='GET')return json({error:'Use GET to open an order.'},405,headers);return json(await getOrderDeskOrder(env,user,url.searchParams.get('id')||''),200,headers);}
 if(path==='/api/order-desk/worksheet'){if(request.method!=='POST')return json({error:'Save the worksheet with POST.'},405,headers);requireJson(request,'worksheet');return json(await saveOrderWorksheet(env,user,await body(request,16384)),200,headers);}
 if(path==='/api/order-desk/cases'){if(request.method!=='POST')return json({error:'Save the case with POST.'},405,headers);requireJson(request,'case');return json(await saveOrderCase(env,user,await body(request,8192)),200,headers);}
 if(path==='/api/order-desk/yards'){if(request.method==='GET')return json(await listDncYards(env,user),200,headers);if(request.method!=='POST')return json({error:'Use GET or POST.'},405,headers);requireJson(request,'yard');return json(await saveDncYard(env,user,await body(request,4096)),200,headers);}
 if(path==='/api/team-chat/read'){if(request.method!=='POST')return json({error:'Open the channel to mark it read.'},405,headers);requireJson(request,'read receipt');return json(await markTeamChannelRead(env,user,await body(request,2048)),200,headers);}
 if(path==='/api/team-activity'){if(request.method!=='GET')return json({error:'Team activity is read-only.'},405,headers);return json(await getTeamActivity(env,user,url.searchParams),200,headers);}
 if(path==='/api/finance/summary'&&request.method==='GET')return json(await financeSummary(env,user),200,headers);
 if(path==='/api/finance/access'&&request.method==='GET')return json(await financeAccess(env,user),200,headers);
 if(path==='/api/finance/invoices'){
  if(request.method==='GET')return json(await listInvoices(env,user,url.searchParams),200,headers);
  if(request.method!=='POST')return json({error:'Use the invoice form.'},405,headers);requireJson(request,'invoice');
  return json(await createInvoice(env,user,await body(request,32768)),200,headers);
 }
 {const m=path.match(/^\/api\/finance\/invoices\/([^/]+)(?:\/(send|payments|void))?$/);if(m){const id=decodeURIComponent(m[1]);
  if(!m[2]){if(request.method!=='GET')return json({error:'Use the invoice actions.'},405,headers);return json(await getInvoice(env,user,id),200,headers);}
  if(request.method!=='POST')return json({error:'Use the invoice actions.'},405,headers);requireJson(request,'invoice action');const input=await body(request,4096);
  return json(m[2]==='send'?await sendInvoice(env,user,id,input):m[2]==='payments'?await recordPayment(env,user,id,input):await voidInvoice(env,user,id,input),200,headers);}}
 if(path==='/api/email/messages'&&request.method==='GET')return json(await listEmail(env,user,url.searchParams),200,headers);
 if(path==='/api/email/send'){if(request.method!=='POST')return json({error:'Use the email form.'},405,headers);requireJson(request,'email');return json(await sendCrmEmail(env,user,await body(request,24576)),200,headers);}
 if(path==='/api/admin/users'){
  requireRank(user,4);
  if(request.method!=='POST')return json({error:'Use the manual user form to create an account.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON user request.',415);
  const created=await createTeamUser(env,user,await body(request,8192),{verifySession:liveSessionVerifier(env,request)});
  let activityRecorded=false;
  try{
   const activityId='user-created:'+created.requestId;
   await run(env.OPS,"INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,'user_created','users',?,'created',? WHERE NOT EXISTS (SELECT 1 FROM events WHERE id=?)",[activityId,user.id,user.name||user.email||'Administrator','admin',created.user.id,JSON.stringify({name:created.user.name,email:created.user.email,role:created.user.role,requestId:created.requestId,sourceAudit:true}),activityId]);
   activityRecorded=true;
  }catch{console.error(JSON.stringify({event:'user_activity_mirror_unavailable',requestId:created.requestId}));}
  return json({...created,activityRecorded},created.duplicate?200:201,headers);
 }
 const userReceipt=path.match(/^\/api\/admin\/users\/requests\/([a-f0-9-]+)$/i);
 if(userReceipt){
  requireRank(user,4);
  if(request.method!=='GET')return json({error:'Use the status check to recover an account receipt.'},405,headers);
  const receipt=await getUserCreationReceipt(env,user,userReceipt[1]);
  return json(receipt||{error:'No completed account creation was found for this request.',code:'USER_REQUEST_NOT_FOUND'},receipt?200:404,headers);
 }
 if(path==='/api/support-reviews'){
  if(request.method==='GET')return json(await listSupportReviews(env,user,url.searchParams),200,headers);
  if(request.method==='POST'){
   if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON review change.',415);
   return json(await mutateSupportReviews(env,user,await body(request,16384),{verifySession:liveSessionVerifier(env,request)}),200,headers);
  }
  return json({error:'Unsupported review action.'},405,headers);
 }
 if(path==='/api/reviews'&&request.method==='GET')return json(await getReviewsWorkspace(env,user,url.searchParams),200,headers);
 if(path==='/api/admin/reviews'){
  if(request.method==='GET'){requireRank(user,4);return json(await getReviewConfiguration(env,user),200,headers);}
  if(request.method==='POST'){
   if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON review request.',415);
   return json(await mutateReviews(env,user,await body(request)),200,headers);
  }
  return json({error:'Unsupported review action.'},405,headers);
 }
 const manualCreate=path.match(/^\/api\/records\/(leads|orders)\/create$/);
 if(manualCreate){
  if(request.method!=='POST')return json({error:'Use the manual entry form to create a record.'},405,headers);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON manual record request.',415);
  return json(await createManualRecord(env,user,manualCreate[1],await body(request,65536)),200,headers);
 }
 const manualReceipt=path.match(/^\/api\/manual-records\/requests\/([^/]+)$/);
 if(manualReceipt&&request.method==='GET'){
  const receipt=await getManualRecordReceipt(env,user,decodeURIComponent(manualReceipt[1]));
  return json(receipt||{error:'Manual entry receipt not found.'},receipt?200:404,headers);
 }
 if(path==='/api/knowledge'&&request.method==='GET'){
  const id=url.searchParams.get('id');
  if(id){const article=await getKnowledgeArticle(env,user,id);return json(article?{article}:{error:'Published article not found.'},article?200:404,headers);}
  return json(await searchKnowledge(env,user,url.searchParams),200,headers);
 }
 if(path==='/api/admin/knowledge'){
  requireRank(user,4);
  if(request.method==='GET'){
   const id=url.searchParams.get('id');
   if(url.searchParams.get('view')==='history')return json(await getKnowledgeHistory(env,user,url.searchParams),200,headers);
   if(id){const document=await getKnowledgeDocument(env,user,id);return json(document?{document}:{error:'Managed article not found.'},document?200:404,headers);}
   return json(await listKnowledgeDocuments(env,user,url.searchParams),200,headers);
  }
  if(request.method==='POST'){
   if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))fail('Send a JSON knowledge request.',415);
   return json(await mutateKnowledge(env,user,await body(request,98304)),200,headers);
  }
  return json({error:'Unsupported knowledge action.'},405,headers);
 }

 if(path==='/api/logout'&&request.method==='POST'){if(auth.session.authMode==='clerk')return json({error:'Sign out through the Clerk client to end this session.'},409,headers);await recordSignIn(env,user,'user_signed_out');const result=await logout(env,request);mergeHeaders(headers,result.headers);headers.append('set-cookie',`${CSRF_COOKIE}=; Max-Age=0; Secure; HttpOnly; Path=/; SameSite=Strict`);await event(env,user,'signed_out','','','completed','Signed out of this portal.');try{await recordShiftReport(env,user,{source:'sign_out'});}catch{console.error(JSON.stringify({event:'shift_report_unavailable'}));}return json({ok:true},200,headers);}
 if(path==='/api/meta'&&request.method==='GET')return json({build:BUILD,modules:metaModules(user),teamDashboards:teamDashboardsMeta(user),orderDesk:orderDeskMeta(user),contactBadges:contactBadgesMeta(user),comms:commsMeta(user),knowledge:knowledgeMeta(user),reviews:reviewsMeta(user),supportReviews:await supportReviewsMeta(env,user),userManagement:await userManagementMeta(env,user),chat:await chatMeta(env,user),crm:{canRead:true},collaboration:{canRead:true,canManageDepartments:rank(user)>=4},oversight:await oversightMeta(env,user),pipeline:pipelineMeta(user),inventory:await inventoryMeta(env,user),ownerAlerts:await ownerAlertsMeta(env,user),workRouting:await workRoutingMeta(env,user),timezone:'Asia/Kolkata',environment:'AUAPW staging',teams:TEAMS.filter(t=>rank(user)>=(typeof t.minRole==='number'?t.minRole:ROLE_RANK[t.minRole]||1)),capabilities:{liveData:true,source:'AUAPW staging',sourceMutations:false,manualLeadCreation:true,manualOrderCreation:true,manualUserCreation:true,personalChat:true,emailDrafting:true,businessDashboard:true,monthlyRecordFilters:true,staffCrm:true,presenceRouting:true,justCallDialer:true,emailWorkspace:true,recordAttribution:true,internalConversations:true,departmentHandoffs:true,teamPresence:true,recordActivityInsights:true,reviewConnections:true,workflowActions:true,aiConfigured:!!env.AI,assistantKnowledge:true,externalActions:false,activityReports:true},identityMode:user.email==='break-glass@local'?'shared admin key':'individual account',measurementStartedAt:(await one(env.OPS,"SELECT value FROM settings WHERE key='measurementStartedAt'"))?.value},200,headers);
 if(path==='/api/team'&&request.method==='GET')return json({rows:await staffList(env)},200,headers);
 if(path==='/api/overview'&&request.method==='GET'){
  const result=await overview(env,user);const allowed=MODULES.filter(m=>rank(user)>=m.min).map(m=>m.key);const counts=await rows(env.OPS,`SELECT status,count(*) AS n FROM ai_jobs WHERE module IN (${allowed.map(()=>'?').join(',')})${rank(user)<3?' AND owner_id=? AND '+MANUAL_JOB_SCOPE_SQL:''} GROUP BY status`,[...allowed,...(rank(user)<3?[user.id,user.id]:[])]);result.ai={queued:0,running:0,completed:0,failed:0,...Object.fromEntries(counts.map(x=>[x.status,Number(x.n)]))};result.teams=TEAMS;return json(result,200,headers);
 }
 const recordMatch=path.match(/^\/api\/records\/([a-z]+)(?:\/([^/]+))?(?:\/(action))?$/);
 if(recordMatch){const [,key,rawId,actionPath]=recordMatch;moduleFor(key,user);const id=rawId?decodeURIComponent(rawId):'';
  if(!id&&request.method==='GET'){const result=await listRecords(env,user,key,url.searchParams);await event(env,user,'workspace_viewed',key,'','opened',`Viewed page ${result.page}; ${result.rows.length} records returned; ${result.total} matching records.`);await assertManualSnapshot(env,user,key,result.rows);return json(result,200,headers);}
  if(id&&!actionPath&&request.method==='GET'){
   const record=await readRecord(env,user,key,id);let viewId=null,openedAt=null;
   if(url.searchParams.get('track')!=='0'){openedAt=new Date().toISOString();viewId=await event(env,user,'record_opened',key,id,'opened','Opened record details.');record.activity_open_count=Number(record.activity_open_count||0)+1;record.activity_last_opened_at=openedAt;record.activity_last_opened_by=user.name||user.email||'Staff member';}
   const [activity,related]=await Promise.all([recordActivity(env,user,key,id),relatedRecords(env,user,key,id)]);
   const p=await policy(env);let automaticJob=null;
   // Leave time for lease cleanup inside the HTTP waitUntil 30-second window.
   if(viewId&&p.enabled&&p.onOpen&&await assistantAllowed(user)){try{const q=await queueForRecord(env,user,key,id,{...record,related_records:related},activity);automaticJob=q.job;if(q.job.requiresLiveSession){if(typeof ctx?.waitUntil==='function'&&(q.created||(q.job.status==='queued'&&q.job.error_code==='AI_SESSION_REQUIRED')))ctx.waitUntil(processJobs(env,{limit:1,jobId:q.job.id,verifySession:liveSessionVerifier(env,request),inferenceTimeoutMs:20000}).catch(()=>console.error(JSON.stringify({event:'auto_session_processing_failed',module:key}))));}else if(q.created)await dispatchJob(env,q.job.id);}catch(e){console.error(JSON.stringify({event:'auto_queue_failed',module:key,code:e.status||'queue_error'}));}}
   const jobs=await listJobs(env,{...jobFilters(user),module:key,recordId:id,pageSize:100});const aiJobs=(jobs.rows||jobs||[]).filter(j=>j.module===key&&(j.record_id===id||j.recordId===id)&&visibleJob(j,user));
   await assertManualSnapshot(env,user,key,[record]);return json({record,activity,related,aiJobs,automaticJob,viewId,openedAt,tracked:!!viewId,source:record.origin==='manual'?'AUAPW manual entry':'AUAPW staging'},200,headers);
  }
  if(id&&actionPath&&request.method==='POST'){const result=await applyAction(env,user,key,id,await body(request));result.activity=await recordActivity(env,user,key,id);await assertManualSnapshot(env,user,key,[result.record]);return json(result,200,headers);}
 }
 if(path==='/api/activity'&&request.method==='GET')return json(await activityList(env,user,url.searchParams),200,headers);
 if(path==='/api/reports'&&request.method==='GET')return json(await reports(env,user,url.searchParams),200,headers);
 if(path==='/api/activity'&&request.method==='POST'){
  const input=await body(request);
  if(input.action==='portal'){
   // One event per record view and portal: which of the four record portals a person opened.
   moduleFor(input.module,user);if(!['leads','orders'].includes(input.module))fail('Record portals are available for leads and orders only.');
   const portal=Object.hasOwn(RECORD_PORTALS,String(input.portal||''))?RECORD_PORTALS[input.portal]:null;if(!portal)fail('Choose a record portal.');
   const view=await one(env.OPS,"SELECT id FROM events WHERE id=? AND actor_id=? AND module=? AND record_id=? AND action='record_opened'",[String(input.viewId||''),user.id,input.module,String(input.recordId)]);
   if(!view)fail('The record-open event was not found.',404);
   const saved=await run(env.OPS,'INSERT OR IGNORE INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) VALUES(?,?,?,?,?,?,?,?,?)',['portal:'+view.id+':'+input.portal,user.id,user.name,user.role,'record_portal_viewed',input.module,String(input.recordId),'opened',`Opened the ${portal} portal. view:${view.id}`]);
   return json({ok:true,duplicate:!saved.meta?.changes},200,headers);
  }
  if(input.action!=='close')fail('Only record-close and record-portal events can be submitted by the browser.');moduleFor(input.module,user);
  const opened=await one(env.OPS,"SELECT id,created_at FROM events WHERE id=? AND actor_id=? AND module=? AND record_id=? AND action='record_opened'",[String(input.viewId||''),user.id,input.module,String(input.recordId)]);
  if(!opened)fail('The record-open event was not found.',404);
  const prior=await one(env.OPS,"SELECT id FROM events WHERE action='record_closed' AND detail=?",['view:'+opened.id]);if(prior)return json({ok:true,duplicate:true},200,headers);
  const duration=Math.max(0,Math.min(86400000,Date.now()-Date.parse(opened.created_at)));const closeId='close:'+opened.id;const result=await run(env.OPS,'INSERT OR IGNORE INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,duration_ms) VALUES(?,?,?,?,?,?,?,?,?,?)',[closeId,user.id,user.name,user.role,'record_closed',input.module,String(input.recordId),'closed','view:'+opened.id,duration]);return json({ok:true,duplicate:!result.meta?.changes,observedDurationMs:duration},200,headers);
 }
 if(path==='/api/ai/jobs'&&request.method==='GET'){
  const result=await listJobs(env,{...jobFilters(user),team:url.searchParams.get('team')||undefined,status:url.searchParams.get('status')||undefined,page:Math.max(1,Math.floor(Number(url.searchParams.get('page'))||1)),pageSize:100});let data=(result.rows||result||[]).filter(j=>visibleJob(j,user));if(url.searchParams.get('team'))data=data.filter(j=>j.team===url.searchParams.get('team'));if(url.searchParams.get('status'))data=data.filter(j=>j.status===url.searchParams.get('status'));return json({rows:data,total:result.total,page:result.page,pageSize:result.pageSize},200,headers);
 }
 if(path==='/api/ai/jobs'&&request.method==='POST'){
  const input=await body(request),key=String(input.module||''),id=String(input.recordId||'');if(!id)fail('Choose a record for the assistant.');const record=await readRecord(env,user,key,id);record.related_records=await relatedRecords(env,user,key,id);const activity=await recordActivity(env,user,key,id);const instruction=String(input.instruction||'').slice(0,1000);teamFor(input.team,user);
  const result=await queueForRecord(env,user,key,id,record,activity,instruction,input.team,false);if(result.job.requiresLiveSession){await processJobs(env,{limit:1,jobId:result.job.id,verifySession:liveSessionVerifier(env,request)});result.job=await getJob(env,result.job.id,user);}else if(result.created)await dispatchJob(env,result.job.id);return json({...result,ok:true},result.created?202:200,headers);
 }
 const jobMatch=path.match(/^\/api\/ai\/jobs\/([^/]+)$/);if(jobMatch&&request.method==='GET'){const job=await getJob(env,decodeURIComponent(jobMatch[1]),user);if(!await visibleCurrentJob(env,job,user))fail('Assistant job not found.',404);return json(job,200,headers);}
 if(path==='/api/ai/run'&&request.method==='POST'){
  await requireAssistant(user);const input=await body(request);if(!(await policy(env)).enabled)fail('Assistant automation is paused.',409);
  if(input.jobId){const job=await getJob(env,input.jobId);if(!await visibleCurrentJob(env,job,user))fail('Assistant job not found.',404);if(job.requiresLiveSession){if(user.email!=='break-glass@local'||user.id!==job.owner_id)fail('Run this analysis using its initiating shared admin sign-in.',403);const result=await processJobs(env,{limit:1,jobId:job.id,verifySession:liveSessionVerifier(env,request)});return json({ok:true,result,job:await getJob(env,job.id,user)},200,headers);}if(await dispatchJob(env,job.id))return json({ok:true,status:'queued',jobId:job.id},202,headers);const result=await processJobs(env,{limit:1,jobId:job.id});return json({ok:true,result,job:await getJob(env,job.id,user)},200,headers);}
  requireRank(user,3);const pending=await listJobs(env,{status:'queued',backgroundOnly:true,pageSize:5});if(env.AI_QUEUE){for(const job of pending.rows)await dispatchJob(env,job.id);return json({ok:true,status:'queued',count:pending.rows.length},202,headers);}return json(await processJobs(env,{limit:1}),200,headers);
 }
 if(path==='/api/settings'&&request.method==='GET'){
  return json(await settingsView(env,user),200,headers);
 }
 if(path==='/api/settings'&&request.method==='PATCH'){
  requireRank(user,4);const input=await body(request),p=input.automation||input.policies||input;if(!p||typeof p!=='object'||Array.isArray(p))fail('Enter valid automation settings.');const old=await policy(env),next={...old,configurationReady:true};for(const k of ['enabled','onOpen'])if(p[k]!==undefined){if(typeof p[k]!=='boolean')fail('Choose a valid automation setting.');next[k]=p[k];}for(const [k,max] of [['maxPerDay',200],['maxPerRun',5]])if(p[k]!==undefined){if(!Number.isInteger(p[k])||p[k]<1||p[k]>max)fail(`Enter ${k} as a whole number from 1 to ${max}.`);next[k]=p[k];}
  const e=eventStatement(env,user,'automation_settings_changed','','','saved',JSON.stringify(next));await env.OPS.batch([env.OPS.prepare("INSERT INTO settings(key,value,updated_by) VALUES('automation',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(JSON.stringify(next),user.id),e.statement]);return json({ok:true,automation:next,policies:next},200,headers);
 }
 return json({error:'Endpoint not found.'},404,headers);
}

async function verifyRuntime(env){
 const previous=await one(env.OPS,"SELECT status FROM deploy_checks WHERE id='data-runtime'");if(previous?.status==='passed')return;
 const checks=[];for(const module of MODULES){try{const result=await listRecords(env,{id:'system',name:'Runtime verification',role:'admin'},module.key,new URLSearchParams('pageSize=1'),{insights:false});checks.push({module:module.key,ok:true,total:result.total});}catch(e){checks.push({module:module.key,ok:false});}}
 await run(env.OPS,"INSERT INTO deploy_checks(id,status,details) VALUES('data-runtime',?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,details=excluded.details,created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",[checks.every(c=>c.ok)?'passed':'failed',JSON.stringify({build:BUILD,modules:checks})]);
}

// Inventory auto-fill: one queue chain indexes the staging catalog 200 products at a time, with a pause
// between batches so the shared catalog database is never flooded. Only one chain runs: a step whose chain
// is no longer the current one stops, and a new chain starts only when the last step is over 5 minutes old.
const INVENTORY_CHAIN_KEY='inventory_index_chain',INVENTORY_STEP_DELAY=20;
async function inventoryChainState(env){const row=await one(env.OPS,'SELECT value FROM settings WHERE key=?',[INVENTORY_CHAIN_KEY]);try{const value=JSON.parse(row?.value||'{}');return value&&typeof value==='object'?value:{};}catch{return {};}}
async function sendInventoryStep(env,chain,delaySeconds=INVENTORY_STEP_DELAY){
 if(typeof env.AI_QUEUE?.send!=='function')return false;
 await run(env.OPS,"INSERT INTO settings(key,value,updated_by) VALUES(?,?,'system') ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by='system',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",[INVENTORY_CHAIN_KEY,JSON.stringify({chain,at:Date.now()})]);
 await env.AI_QUEUE.send({kind:'inventory-index',chain},{contentType:'json',delaySeconds});return true;
}
export async function kickInventoryIndex(env){
 const state=await one(env.OPS,'SELECT status FROM ops_catalog_index_state WHERE id=1');if(!state||state.status==='ready')return false;
 const current=await inventoryChainState(env);if(current.chain&&Date.now()-Number(current.at||0)<5*60e3)return false;
 return sendInventoryStep(env,crypto.randomUUID(),5);
}
export async function runInventoryStep(env,body){
 const current=await inventoryChainState(env);if(typeof body?.chain!=='string'||current.chain!==body.chain)return {stopped:true};
 const result=await continueInventoryIndex(env);if(result.advanced&&!result.done)await sendInventoryStep(env,body.chain);
 return result;
}

export async function scheduledRun(env){
 try{await kickInventoryIndex(env);}catch{console.error(JSON.stringify({event:'inventory_index_kick_failed'}));}
 // Give routing its own invocation and D1 budget. Presence heartbeats also
 // dispatch bounded work directly; routing remains independent of AI policy.
 if(typeof env.AI_QUEUE?.send==='function')await env.AI_QUEUE.send({kind:'work-routing'},{contentType:'json'});
 await dispatchDepartmentRouting(env);
 await pruneReviewCache(env);
 await scheduledSupportReviews(env);
 // The handoff chain runs independently of the AI policy: start chains for newly paid orders and retry queued steps.
 try{await startPaidOrderChains(env,{limit:5});await assignQueuedSteps(env,{limit:3});}catch{console.error(JSON.stringify({event:'pipeline_schedule_unavailable'}));}
 await verifyRuntime(env);
 const p=await policy(env);if(!p.enabled)return {paused:true};
 const system={id:'system',name:'Scheduled AI',role:'admin'};
 // Bounded scans only consider eligible records. Cursor is initialized to deployment
 // time so an existing backlog is not silently bulk-processed.
 for(const team of TEAMS){
  const m=MODULES.find(x=>x.key===team.module);if(!m)continue;
  const cursor=await one(env.OPS,'SELECT cursor FROM scans WHERE team=?',[team.key]);if(!cursor){await run(env.OPS,'INSERT OR IGNORE INTO scans(team,cursor) VALUES(?,?)',[team.key,JSON.stringify({time:new Date().toISOString().replace('T',' ').slice(0,19),id:''})]);continue;}
  const fields=(await import('./schema.js')).SOURCE_COLUMNS[m.table].map(x=>x.key),time=fields.includes('updated_at')?'updated_at':fields.includes('created_at')?'created_at':null;if(!time)continue;
  let checkpoint;try{checkpoint=JSON.parse(cursor.cursor);}catch{checkpoint={time:cursor.cursor,id:''};}
  const eligible=await rows(env.READ,`SELECT id,${time} AS changed_at FROM "${m.table}" WHERE (${m.where||'1=1'}) AND (${time}>? OR (${time}=? AND id>?)) ORDER BY ${time} ASC,id ASC LIMIT 3`,[checkpoint.time,checkpoint.time,checkpoint.id]);
  for(const row of eligible){
   const record=await readRecord(env,system,m.key,row.id);if(team.key==='reputation'&&!['resolved','closed'].includes(record.status))continue;
   let owner=system;const assigned=record.workflow_assigned_to||record.assigned_to;if(assigned){const staff=await one(env.READ,"SELECT id,name,role,is_active FROM users WHERE id=?",[assigned]);if(staff?.is_active&&rank(staff)>=Math.max(m.min,team.minRole))owner=staff;}const snapshot=owner===system?record:await readRecord(env,owner,m.key,row.id);snapshot.related_records=await relatedRecords(env,owner,m.key,row.id);
   const q=await enqueueJob(env,{team:team.key,module:m.key,recordId:row.id,user:owner,record:snapshot,activity:[],automatic:true});if(q.created)await dispatchJob(env,q.job.id);if(m.key==='leads')await linkScheduledSuggestion(env,m.key,row.id,q.job.id);
  }
  if(eligible.length)await run(env.OPS,'UPDATE scans SET cursor=? WHERE team=?',[JSON.stringify({time:eligible[eligible.length-1].changed_at,id:eligible[eligible.length-1].id}),team.key]);
 }
 const result=await processJobs(env,{limit:p.maxPerRun});
 await run(env.OPS,"INSERT INTO deploy_checks(id,status,details) VALUES('scheduler','passed',?) ON CONFLICT(id) DO UPDATE SET status='passed',details=excluded.details,created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",[JSON.stringify({lastRun:new Date().toISOString(),result})]);
 return result;
}
const worker = {
 async fetch(request,env,ctx){
  const url=new URL(request.url);
  try{
   if(url.pathname==='/health'&&['GET','HEAD'].includes(request.method))return json({ok:true,app:'AUAPW Operations',build:BUILD,authenticationRequired:true,aiConfigured:!!env.AI,unifiedWorkspace:true,knowledgeArticles:127,assistantKnowledge:true,manualLeadCreation:true,manualOrderCreation:true,manualUserCreation:true,personalChat:true,emailDrafting:true,businessDashboard:true,monthlyRecordFilters:true,staffCrm:true,presenceRouting:true,justCallDialer:true,emailWorkspace:true,recordAttribution:true,internalConversations:true,departmentHandoffs:true,teamPresence:true,recordActivityInsights:true,reviewConnections:true});
   if(url.pathname==='/reviews'&&['GET','HEAD'].includes(request.method)){
    const nonce=token(),headers=new Headers(SECURITY),[links,contact]=await Promise.all([getPublicReviewLinks(env),getPublicContactBadges(env)]);
    headers.set('content-type','text/html; charset=utf-8');headers.set('content-security-policy',`default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
    const logo=UI_HTML.match(/href="(data:image\/jpeg;base64,[A-Za-z0-9+/=]+)"/)?.[1]||'';
    return new Response(request.method==='HEAD'?null:renderPublicReviewPage(links,logo,nonce,contact),{headers});
   }
   if(url.pathname==='/contact'&&['GET','HEAD'].includes(request.method)){
    const nonce=token(),headers=new Headers(SECURITY),contact=await getPublicContactBadges(env);
    headers.set('content-type','text/html; charset=utf-8');headers.set('content-security-policy',`default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
    const logo=UI_HTML.match(/href="(data:image\/jpeg;base64,[A-Za-z0-9+/=]+)"/)?.[1]||'';
    return new Response(request.method==='HEAD'?null:renderPublicContactPage(contact,logo,nonce),{headers});
   }
   if(url.pathname==='/invite'&&['GET','HEAD'].includes(request.method)){
    const nonce=token(),headers=new Headers(SECURITY);headers.set('content-type','text/html; charset=utf-8');headers.set('cache-control','no-store');headers.set('referrer-policy','no-referrer');
    headers.set('content-security-policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
    return new Response(request.method==='HEAD'?null:renderInvitePage(nonce),{headers});
   }
   if(url.pathname===GMAIL_CALLBACK_PATH&&request.method==='GET'){
    // Google sends the browser back here. This runs before the /api/ sign-in check because the portal's own
    // session cookie may be SameSite=Strict and is not sent on this cross-site redirect. The one-time state, its
    // 10-minute expiry and the nonce cookie set by POST /api/gmail/connect tie the answer to the teammate who started it.
    const q=url.searchParams,result=await gmailConnectFinish(env,{origin:url.origin,code:q.get('code'),state:q.get('state'),error:q.get('error'),nonce:cookies(request)[GMAIL_STATE_COOKIE]});
    const headers=new Headers(SECURITY);headers.set('cache-control','no-store');headers.set('referrer-policy','no-referrer');
    headers.append('set-cookie',`${GMAIL_STATE_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`);
    headers.set('location',`/#/comms?gmail=${result.ok?'connected':'failed&reason='+encodeURIComponent(result.reason||'unknown')}`);
    return new Response(null,{status:303,headers});
   }
   // Customer quote and invoice pages, the logo used in branded emails, and the signed card-gateway webhook. No staff sign-in.
   if(url.pathname==='/webhooks/authorize-net'&&request.method==='POST')return await handleGatewayWebhook(request,env);
   if(url.pathname==='/brand/logo.jpg'||url.pathname.startsWith('/q/')||url.pathname.startsWith('/i/')){const page=await handleBillingPublic(request,env,url,{security:SECURITY});if(page)return page;}
   if(url.pathname.startsWith('/media/backdrops/')){const media=backdropResponse(url.pathname,request.method,SECURITY);if(media)return media;}
   // Admin Popat's phone report for JustCall's AI Voice Agent. It has its own shared-secret check and answers only the owner's number.
   if(url.pathname===VOICE_PATH)return await ownerVoiceBriefing(request,env);
   if(url.pathname.startsWith('/api/'))return await handleApi(request,env,ctx,url);
   if(url.pathname==='/'||url.pathname==='/admin'||url.pathname.startsWith('/admin/')){
    const nonce=token(),headers=new Headers(SECURITY);headers.set('content-type','text/html; charset=utf-8');headers.set('permissions-policy',JUSTCALL_PAGE_PERMISSIONS);headers.set('content-security-policy',`default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; frame-src https://app.justcall.io; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${GATEWAY_PAGE_ORIGINS.join(' ')}`);return new Response(UI_HTML.replaceAll('__CSP_NONCE__',nonce),{headers});
   }
   return json({error:'Not found.'},404);
  }catch(e){const status=Number(e.status)||500;const incident=crypto.randomUUID();console.error(JSON.stringify({event:'request_failed',incident,path:url.pathname.slice(0,150),status}));const safeKnowledge=e.knowledge===true&&['KNOWLEDGE_STORAGE_INVALID','KNOWLEDGE_STORAGE_UNAVAILABLE','KNOWLEDGE_UNAVAILABLE'].includes(e.code);const safeReviews=e.reviews===true&&['REVIEW_STORAGE_INVALID','REVIEW_STORAGE_UNAVAILABLE','REVIEW_STORAGE_ERROR'].includes(e.code);const safeManual=e.manualRecord===true&&['MANUAL_SAVE_UNCERTAIN','MANUAL_STORAGE_UNAVAILABLE','MANUAL_STORAGE_INVALID'].includes(e.code);const safeUser=e.userCreation===true&&['USER_SAVE_UNCERTAIN','USER_STORAGE_UNAVAILABLE','USER_STORAGE_INVALID'].includes(e.code);const safeChat=e.chat===true&&/^CHAT_[A-Z_]+$/.test(String(e.code||''));const safeDashboard=e.dashboard===true&&/^(?:COST_|SOURCE_ORDER_|DASHBOARD_)[A-Z_]+$/.test(String(e.code||''));const safeRouting=e.routing===true&&/^ROUTING_[A-Z_]+$/.test(String(e.code||''));const safeCrm=e.crm===true&&/^CRM_[A-Z_]+$/.test(String(e.code||''));const safeCollaboration=e.collaboration===true&&/^COLLABORATION_[A-Z_]+$/.test(String(e.code||''));const safeOversight=e.oversight===true&&/^OVERSIGHT_[A-Z_]+$/.test(String(e.code||''));const safePipeline=e.pipeline===true&&/^PIPELINE_[A-Z_]+$/.test(String(e.code||''));const safeInventory=e.inventory===true&&/^INVENTORY_[A-Z_]+$/.test(String(e.code||''));const safeInvite=(e.activity===true&&/^ACTIVITY_[A-Z_]+$/.test(String(e.code||'')))||(e.invite===true&&/^INVITE_[A-Z_]+$/.test(String(e.code||'')))||(e.accessPlan===true&&/^ACCESS_PLAN_[A-Z_]+$/.test(String(e.code||'')))||(e.finance===true&&/^FINANCE_[A-Z_]+$/.test(String(e.code||'')))||(e.teamChat===true&&/^TEAM_CHAT_[A-Z_]+$/.test(String(e.code||'')))||(e.orderDesk===true&&/^ORDER_DESK_[A-Z_]+$/.test(String(e.code||'')))||(e.contactBadges===true&&/^CONTACT_BADGE_[A-Z_]+$/.test(String(e.code||'')))||(e.comms===true&&/^COMMS_[A-Z_]+$/.test(String(e.code||'')))||(e.billing===true&&/^(?:BILLING|BOOKS|GATEWAY)_[A-Z_]+$/.test(String(e.code||'')))||(e.supportReviews===true&&/^SUPPORT_REVIEW[A-Z_]*$/.test(String(e.code||'')));return json({error:status<500||safeKnowledge||safeReviews||safeManual||safeUser||safeChat||safeDashboard||safeRouting||safeCrm||safeCollaboration||safeOversight||safePipeline||safeInventory||safeInvite?e.message:'The request could not be completed. Please try again.',...((e.knowledge===true||e.reviews===true||e.manualRecord===true||e.userCreation===true||e.chat===true||e.dashboard===true||e.routing===true||e.crm===true||e.collaboration===true||e.oversight===true||e.pipeline===true||e.inventory===true||e.invite===true||e.finance===true||e.activity===true||e.teamChat===true||e.orderDesk===true||e.contactBadges===true||e.comms===true||e.partPrices===true||e.billing===true||e.supportReviews===true)&&typeof e.code==='string'?{code:e.code}:{}),...(e.orderDesk===true&&e.doNotCall?{doNotCall:e.doNotCall}:{}),incident},status);}
 },
 async scheduled(controller,env,ctx){
  // Owner alerts run first and on their own: an assistant scheduling failure never stops an away report or escalation.
  try{await runOwnerAlertCron(env);}catch{console.error(JSON.stringify({event:'owner_alert_cron_failed'}));}
  try{await runOwnerDailyCron(env);}catch{console.error(JSON.stringify({event:'owner_daily_cron_failed'}));}
  await scheduledRun(env);
 },
 async queue(batch,env,ctx){
  let aiEnabled;
  for(const [index,message] of batch.messages.entries()){
   if(index>0){message.retry({delaySeconds:60});continue;}
   if(message.body?.kind==='department-routing'){
    try{await assignAvailableHandoffs(env,{limit:2});await assignSupportReviews(env,{limit:3}).catch(()=>console.error(JSON.stringify({event:'support_review_routing_unavailable'})));message.ack();}catch{console.error(JSON.stringify({event:'department_routing_queue_retry'}));message.retry({delaySeconds:60});}
    continue;
   }
   if(message.body?.kind==='inventory-index'){
    try{await runInventoryStep(env,message.body);message.ack();}catch{console.error(JSON.stringify({event:'inventory_index_queue_retry'}));message.retry({delaySeconds:120});}
    continue;
   }
   if(message.body?.kind==='work-routing'){
    try{await assignAvailableWork(env,{limit:2});message.ack();}catch{console.error(JSON.stringify({event:'work_routing_queue_retry'}));message.retry({delaySeconds:60});}
    continue;
   }
   aiEnabled??=(await policy(env)).enabled;if(!aiEnabled){message.ack();continue;}
   const id=message.body?.jobId;if(typeof id!=='string'||id.length>200){message.ack();continue;}
   try{if((await getJob(env,id))?.requiresLiveSession){message.ack();continue;}await processJobs(env,{limit:1,jobId:id});const job=await getJob(env,id);
    if(job?.module==='__verification__'&&['completed','failed'].includes(job.status)){await run(env.OPS,"INSERT INTO deploy_checks(id,status,details) VALUES('ai-runtime',?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,details=excluded.details,created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",[job.status==='completed'?'passed':'failed',JSON.stringify({model:job.model,jobId:job.id,finishedAt:job.finishedAt,error:job.error||null,synthetic:true})]);await verifyRuntime(env);}
    if(job&&['queued','running'].includes(job.status)){const due=job.nextAttemptAt?Date.parse(job.nextAttemptAt):Date.now()+60000;message.retry({delaySeconds:Math.max(60,Math.min(43200,Math.ceil((due-Date.now())/1000)))});}else message.ack();
   }catch(e){console.error(JSON.stringify({event:'queue_retry',jobId:id}));message.retry({delaySeconds:60});}
  }
 },
};
export default worker;
