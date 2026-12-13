import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {UI_HTML} from '../src/ui.js';

const assets=['knowledge-ui.js','reviews-ui.js','users-ui.js','chat-ui.js','chat-ui.css','dashboard-ui.js','dashboard-ui.css','availability-ui.js','availability-ui.css','crm-ui.js','crm-ui.css','collaboration-ui.js','collaboration-ui.css'];
const script=UI_HTML.match(/<script nonce="__CSP_NONCE__">([\s\S]*?)<\/script>/)?.[1];
const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');

test('built portal embeds every workspace asset byte-for-byte, including JavaScript replacement metacharacters',()=>{
  assert.ok(script,'The built portal must contain its nonce-bearing executable script.');
  for(const name of assets){const original=read(name);assert.ok(UI_HTML.includes(original),name+' must be embedded without string-replacement expansion.');assert.equal(UI_HTML.indexOf(original),UI_HTML.lastIndexOf(original),name+' must be embedded once.');}
  const dashboard=read('dashboard-ui.js');assert.ok(dashboard.includes("'$'"),'Real currency code exercises the $\' replacement metacharacter.');
  const integer=script.match(/function dashInteger\([^\n]+/)[0],money=script.match(/function dashMoney\(value,signed=false\)\{[\s\S]*?\n\}/)[0];
  const format=new Function(integer+'\n'+money+'\nreturn dashMoney;')();
  assert.equal(format(10001),'$100.01');assert.equal(format(Number.MAX_SAFE_INTEGER),'$90,071,992,547,409.91');
  assert.doesNotMatch(UI_HTML,/__(?:KNOWLEDGE|REVIEWS|USERS|CHAT|DASHBOARD|AVAILABILITY|CRM|COLLABORATION)_UI_(?:CODE|STYLES)__/);
  assert.doesNotThrow(()=>new Function(script));
});

test('release manifest includes the actual source inputs used by the embedded workspaces',()=>{
  const manifest=JSON.parse(readFileSync(new URL('../dist/manifest.json',import.meta.url),'utf8'));
  const names=new Set(manifest.sourceInputs.map(item=>item.file));
  for(const name of assets)assert.ok(names.has('src/'+name),'Missing release source input: '+name);
});

function shell(){
  const nodes=new Map(),listeners=new Map(),delegations=[];
  const node=key=>{if(!nodes.has(key))nodes.set(key,{innerHTML:'',textContent:'',value:'',children:[],dataset:{},style:{},isConnected:true,
    classList:{add(){},remove(){},toggle(){}},setAttribute(){},removeAttribute(){},addEventListener(){},removeEventListener(){},focus(){},closest:()=>null,contains:()=>true,querySelector:()=>null,querySelectorAll:()=>[]});return nodes.get(key);};
  const context=vm.createContext({console,URL,URLSearchParams,Intl,Date,Map,Set,crypto:{randomUUID},setTimeout,clearTimeout,setInterval,clearInterval,
    document:{querySelector:node,querySelectorAll:()=>[],body:{style:{}},documentElement:{dataset:{}},activeElement:null,hidden:false,
      addEventListener:(name,fn)=>{if(!listeners.has(name))listeners.set(name,[]);listeners.get(name).push(fn);},removeEventListener(){}},
    window:{addEventListener(){},removeEventListener(){}},location:{hash:'#/admin/dashboard'},history:{pushState(){}},navigator:{clipboard:{writeText:async()=>{}}},
    localStorage:{getItem:()=>null,setItem(){},removeItem(){}},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},CSS:{escape:String},
    fetch:async()=>({ok:false,status:401,json:async()=>({error:'Fixture requires sign-in.'})}),
  });
  const end=script.lastIndexOf('\napplyMotionPreference();');assert.ok(end>0,'The fixture must stop before application bootstrap, not before workspace definitions.');
  vm.runInContext(script.slice(0,end)+'\nglobalThis.shell={S,CRM,AV,DASH_COST,CHAT,COLLAB,TEAM_PRESENCE,normalizeRoute,routeHref,buildNav,closeModal,showAuth,navigate,renderRecords,renderRecordDrawer,'
    +'setApi(fn){api=fn;},setCrmHandler(fn){handleCrmRecordAction=fn;},setCostHandler(fn){openOrderCosts=fn;},setCollaborationHandler(fn){handleCollaborationRecordAction=fn;}};})();',context);
  const ui=context.shell;ui.S.user={id:'fixture-staff',email:'fixture@example.invalid',role:'staff',name:'Fixture Staff'};ui.S.meta={modules:[{key:'leads',label:'Leads',columns:[]},{key:'orders',label:'Orders',columns:[]}],teams:[],crm:{canRead:true},chat:{canRead:true,contextModules:['leads','orders']},collaboration:{canRead:true,canManageDepartments:false},workRouting:{canViewTeamPresence:false},knowledge:{},reviews:{},identityMode:'individual account'};
  ui.setCrmHandler(async(...values)=>delegations.push(['crm',...values]));ui.setCostHandler(async(...values)=>delegations.push(['cost',...values]));
  return {ui,node,listeners,delegations};
}

test('compiled shell exposes the new public routes and role-approved navigation',()=>{
  const {ui,node}=shell();
  assert.equal(ui.normalizeRoute('#/admin/my-crm?status=open'),'crm/home?status=open');assert.equal(ui.normalizeRoute('#/admin/communications'),'crm/settings');assert.equal(ui.routeHref('crm/home'),'#/admin/my-crm');assert.equal(ui.routeHref('crm/settings'),'#/admin/communications');assert.equal(ui.routeHref('assistant/chat?mode=email'),'#/admin/assistant?mode=email');
  assert.equal(ui.normalizeRoute('#/admin/handoffs?department=buying'),'collaboration/queues?department=buying');assert.equal(ui.normalizeRoute('#/admin/departments/settings'),'collaboration/settings');assert.equal(ui.normalizeRoute('#/admin/departments'),'departments');assert.equal(ui.normalizeRoute('#/admin/departments/sales'),'ai/sales');assert.equal(ui.routeHref('collaboration/queues'),'#/admin/handoffs');assert.equal(ui.routeHref('collaboration/settings'),'#/admin/departments/settings');
  ui.buildNav();assert.match(node('#primary-nav').innerHTML,/My CRM/);assert.match(node('#primary-nav').innerHTML,/AUAPW Assistant/);assert.match(node('#primary-nav').innerHTML,/Buying &amp; Support/);assert.match(node('#admin-nav').innerHTML,/Calls &amp; email/);assert.doesNotMatch(node('#admin-nav').innerHTML,/Department routing/);
  ui.S.user.role='admin';ui.S.meta.collaboration.canManageDepartments=true;ui.buildNav();assert.match(node('#admin-nav').innerHTML,/Department routing/);
});

test('compiled document delegation invokes each collaboration, CRM or order-cost action exactly once',async()=>{
  const {ui,listeners,delegations}=shell();ui.setCollaborationHandler(async(...values)=>delegations.push(['collaboration',...values]));
  const crm={dataset:{crmAction:'email',crmModule:'orders',crmId:'fixture-order'}},cost={dataset:{orderId:'fixture-order'}},collaboration={dataset:{collaborationModule:'orders',collaborationId:'fixture-order'}};
  for(const target of [{closest:selector=>selector==='[data-collaboration-record]'?collaboration:null},{closest:selector=>selector==='[data-crm-action]'?crm:null},{closest:selector=>selector==='[data-action="order-costs"]'?cost:null}])for(const listener of listeners.get('click')||[])await listener({target,preventDefault(){}});
  assert.deepEqual(delegations,[['collaboration','orders','fixture-order'],['crm','email','orders','fixture-order'],['cost','fixture-order']]);
});

test('compiled modal close cancels private modal callbacks while keeping the CRM page usable; sign-out clears every workspace',()=>{
  const {ui,node}=shell(),page={fixture:true};ui.CRM.view=page;ui.CRM.modal={fixture:true};ui.COLLAB.view=page;ui.COLLAB.modal={fixture:true};ui.DASH_COST.view={fixture:true};
  ui.closeModal();assert.equal(ui.CRM.view,page);assert.equal(ui.CRM.modal,null);assert.equal(ui.COLLAB.view,page);assert.equal(ui.COLLAB.modal,null);assert.equal(ui.DASH_COST.view,null);assert.equal(node('#modal-host').innerHTML,'');
  ui.CRM.settingsDraft={signature:'Private signature'};ui.CRM.pending.set('fixture',{private:true});ui.AV.state={available:true};ui.TEAM_PRESENCE.state={private:true};ui.CHAT.work.set('fixture',{draft:'Private chat'});ui.COLLAB.pending.set('fixture',{body:'Private comment'});ui.COLLAB.drafts.set('fixture',{note:'Private handoff'});ui.DASH_COST.orders.set('fixture',{private:true});
  ui.showAuth();assert.equal(ui.S.user,null);assert.equal(ui.CRM.settingsDraft,null);assert.equal(ui.CRM.pending.size,0);assert.equal(ui.AV.state,null);assert.equal(ui.TEAM_PRESENCE.state,null);assert.equal(ui.CHAT.work.size,0);assert.equal(ui.COLLAB.pending.size,0);assert.equal(ui.COLLAB.drafts.size,0);assert.equal(ui.DASH_COST.orders.size,0);assert.equal(node('#page').innerHTML,'');
});

test('compiled navigation closes the visible modal and independently cancels page and modal state',async()=>{
  const {ui,node}=shell(),calls=[];ui.setApi(async path=>{calls.push(path);return {ok:true,rows:[],total:0,page:1,pageSize:25,departments:['buying','support']};});
  ui.CRM.view={fixture:true};ui.CRM.modal={fixture:true};ui.COLLAB.view={fixture:true};ui.COLLAB.modal={fixture:true};ui.TEAM_PRESENCE.state={private:true};node('#modal-host').innerHTML='<div>Open modal</div>';
  await ui.navigate('admin/handoffs?department=buying');assert.equal(node('#modal-host').innerHTML,'');assert.equal(ui.CRM.view,null);assert.equal(ui.CRM.modal,null);assert.equal(ui.COLLAB.modal,null);assert.equal(ui.TEAM_PRESENCE.state,null);assert.equal(ui.COLLAB.view.name,'queues');assert.equal(ui.COLLAB.view.department,'buying');assert.match(node('#page').innerHTML,/Buying &amp; Support/);assert.deepEqual(calls,['/api/collaboration/queues?department=buying&status=queued&page=1']);
});

test('compiled users list loads administrator presence concurrently and keeps unavailable presence distinct from an empty directory',async()=>{
  const {ui,node}=shell(),calls=[];ui.S.user.role='admin';ui.S.meta.modules.push({key:'users',label:'Team & users',columns:[{key:'id',label:'User ID'},{key:'name',label:'Name'}]});ui.S.meta.workRouting.canViewTeamPresence=true;
  const staff={id:'fixture-staff',name:'Fixture Staff',email:'fixture@example.invalid',role:'staff',online:true,lastSeenAt:'2026-11-28T22:00:00Z',lastOpenedAt:null,lastEditedAt:null,viewCount:2};
  ui.setApi(async path=>{calls.push(path);return path==='/api/work/team-presence'?{ok:true,storageReady:true,leaseSeconds:300,heartbeatSeconds:60,staff:[staff]}:{rows:[staff],total:1};});await ui.renderRecords('users',ui.S.request);assert.ok(calls.includes('/api/work/team-presence'));assert.match(node('#page').innerHTML,/Who is online/);assert.match(node('#team-presence-content').innerHTML,/1 online at last refresh/);assert.match(node('#page').innerHTML,/data-open-module="users"/);
  ui.setApi(async path=>{if(path==='/api/work/team-presence')throw new Error('Presence unavailable');return {rows:[staff],total:1};});await ui.renderRecords('users',ui.S.request);assert.match(node('#team-presence-content').innerHTML,/could not be verified/);assert.doesNotMatch(node('#team-presence-content').innerHTML,/1 online|Offline/);assert.match(node('#page').innerHTML,/Fixture Staff/);
  calls.length=0;ui.S.meta.workRouting.canViewTeamPresence=false;ui.setApi(async path=>{calls.push(path);return {rows:[staff],total:1};});await ui.renderRecords('users',ui.S.request);await Promise.resolve();assert.equal(calls.filter(path=>path!=='/api/admin/portal-access').length,1);assert.ok(calls.includes('/api/admin/portal-access'));assert.match(node('#page').innerHTML,/TEAMS AND ACCESS/);assert.doesNotMatch(node('#page').innerHTML,/Who is online/);
});

test('compiled record drawer exposes exact contextual assistant and collaboration actions',()=>{
  const {ui,node}=shell();ui.S.drawer={type:'record',module:'orders',id:'order/fixture&one',tab:'overview',data:{record:{id:'order/fixture&one',customer_name:'Fixture Customer',workflow_assigned_to:ui.S.user.id},activity:[],aiJobs:[]}};
  ui.renderRecordDrawer();const html=node('#drawer-host').innerHTML;assert.match(html,/data-collaboration-record="true" data-collaboration-module="orders" data-collaboration-id="order\/fixture&amp;one"/);assert.match(html,/assistant\/chat\?module=orders&amp;recordId=order%2Ffixture%26one/);assert.match(html,/Ask about this order/);
});

test('compiled leads board renders the seven stage columns with counts and a move menu per card',async()=>{
  const {ui,node}=shell(),calls=[];
  const stages=[['new','New'],['contacted','Contacted'],['quote_sent','Quote sent'],['negotiating','Negotiating'],['payment_pending','Payment pending'],['won','Won'],['lost','Lost']].map(([key,label])=>({key,label}));
  const card={id:'lead<1>',name:'Fixture <Buyer>',part:'Engine',vehicle:'2015 Honda Civic',owner:'Fixture Staff',ownerId:'fixture-staff',stage:'contacted',lostReason:'',revision:2};
  ui.setApi(async path=>{calls.push(path);return {stages,columns:stages.map(stage=>({key:stage.key,label:stage.label,count:stage.key==='contacted'?1:0,cards:stage.key==='contacted'?[card]:[]})),total:1,shown:1,limit:100,truncated:false,scope:'all',limitedToAssigned:false,stagesReady:true,canMove:true};});
  await ui.navigate('board/leads');const html=node('#page').innerHTML;
  assert.deepEqual(calls,['/api/leads/board']);
  for(const label of ['New','Contacted','Quote sent','Negotiating','Payment pending','Won','Lost'])assert.match(html,new RegExp('<h2>'+label+'</h2>'));
  assert.match(html,/Fixture &lt;Buyer&gt;/);assert.doesNotMatch(html,/Fixture <Buyer>/);assert.match(html,/data-lead-stage="lead&lt;1&gt;"/);assert.match(html,/In Contacted/);assert.match(html,/Move to Won/);
});

test('compiled team workspace renders its three tiles and an escaped order queue with team actions',async()=>{
  const {ui,node}=shell(),calls=[];ui.S.meta.teamWorkspaces=[{key:'billing',label:'Billing'}];
  const stages=[{key:'to_invoice',label:'To invoice'},{key:'invoiced',label:'Invoiced'},{key:'paid',label:'Paid',handoff:true}];
  const row={id:'7f0c0a4e-1111-4222-8333-444455556666',sourceModule:'orders',sourceId:'order<1>',reference:'Order <A1>',customer:'Fixture <Buyer>',detail:'',totalCents:12345,currency:'USD',team:'billing',stage:'to_invoice',stageLabel:'To invoice',assignedTo:'',assignedName:'',trackingCarrier:'',trackingNumber:'',dispute:'none',revision:1,createdAt:'2026-12-13T10:00:00Z',canMove:false,canTake:true};
  ui.setApi(async path=>{calls.push(path);return {team:'billing',label:'Billing',stages,tiles:[{key:'to_invoice',label:'To invoice',count:1},{key:'invoiced',label:'Invoiced',count:0},{key:'paid',label:'Paid (handed on)',count:4}],rows:[row],total:1,page:1,pageSize:50,limitedToAssigned:true,ready:true};});
  await ui.navigate('team/billing');const html=node('#page').innerHTML;
  assert.deepEqual(calls,['/api/teams/billing/queue']);
  assert.match(html,/Paid \(handed on\)<\/span><strong>4<\/strong>/);assert.match(html,/Order &lt;A1&gt;/);assert.match(html,/Fixture &lt;Buyer&gt;/);assert.match(html,/\$123\.45/);
  assert.match(html,/data-flow-take=/);assert.doesNotMatch(html,/data-flow-stage=/);assert.match(html,/assigned to you and the ones nobody has taken/);
  ui.S.meta.teamWorkspaces=[];await ui.navigate('team/billing');assert.match(node('#page').innerHTML,/not on this team/);assert.equal(calls.length,1);
});

test('compiled team chat renders escaped messages, a day report card and the agent’s report button',async()=>{
  const {ui,node}=shell(),calls=[];ui.S.meta.capabilities={teamChat:true};
  ui.buildNav();assert.match(node('#primary-nav').innerHTML,/data-route="team-chat"/);
  const report={from:'2026-12-12T15:30:00.000Z',to:'2026-12-13T15:30:00.000Z',leadMoves:3,quotes:2,won:1,lost:0,orderMoves:0,handedOn:0,followUps:1,notes:4,opened:9,pending:2,inProgress:5,calls:null};
  const rows=[{id:'m1',kind:'message',author:{id:'a',name:'Fixture <Agent>'},body:'Hello <team>',reportDate:null,report:null,createdAt:'2026-12-13T10:00:00Z'},{id:'m2',kind:'day_report',author:{id:'b',name:'Fixture Staff'},body:'Day report',reportDate:'2026-12-13',report,createdAt:'2026-12-13T15:30:00Z'}];
  ui.setApi(async path=>{calls.push(path);return {ready:true,rows,hasMore:false,settings:{enabled:true,hour:21,revision:1},canManage:false,canReport:true,timezone:'Asia/Kolkata'};});
  await ui.navigate('team-chat');const html=node('#page').innerHTML;
  assert.deepEqual(calls,['/api/team-chat']);assert.match(html,/Fixture &lt;Agent&gt;/);assert.match(html,/Hello &lt;team&gt;/);assert.doesNotMatch(html,/Hello <team>/);
  assert.match(html,/Quotes sent<\/span><strong>2<\/strong>/);assert.match(html,/In progress now<\/span><strong>5<\/strong>/);assert.match(html,/JustCall is not connected/);
  assert.match(html,/Post my day report now/);assert.doesNotMatch(html,/Day report settings/);assert.match(html,/9 PM India time/);
});
