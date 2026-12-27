// Customer order sync: staff shipping updates in the portal reach the customer's own order on auapw.com.
//
// The website (auapw.com) shows each customer their orders, the order status, the carrier and the
// tracking number, plus the 'status' and 'tracking' events on the order's timeline. This module writes
// exactly those fields, the same way the website's own admin does, so the customer's order page and
// the Track your order page update as soon as Shipping saves.
//
// It only runs when STORE (the live website database) is bound AND CUSTOMER_SYNC is 'on'. Without both,
// nothing is written and the portal behaves as before. It never moves an order backwards, never touches
// cancelled or refunded orders, never changes payment fields and never sends the customer an email.

const STATUS_STEP=Object.freeze({new:0,pending:0,paid:1,processing:2,shipped:3,delivered:4});
const CLOSED=new Set(['cancelled','canceled','refunded']);
const MAX_TEXT=80;

export function customerSyncEnabled(env){
 return typeof env?.STORE?.prepare==='function'&&typeof env.STORE.batch==='function'&&String(env?.CUSTOMER_SYNC||'').trim().toLowerCase()==='on';
}

const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,MAX_TEXT);
// Thirteen or more digits in a row (spaces and dashes allowed) look like a card number: never sent to the website.
const looksLikeCard=value=>/(?:\d[ -]?){13,}/.test(String(value||''));

/** The order status a Shipping worksheet implies: picked up, in transit or delayed means shipped. */
export function statusFromDelivery(deliveryStatus){
 const value=String(deliveryStatus||'').toLowerCase();
 if(value==='delivered')return 'delivered';
 if(['picked_up','in_transit','delayed'].includes(value))return 'shipped';
 return null;
}

/**
 * Works out what to change on the website order. Pure: no database access.
 * Returns {skip} with a reason, or {sets,params,events} for the update.
 */
export function planOrderUpdate(order,{status=null,carrier='',trackingNumber=''}={},staffName='Staff'){
 if(!order)return {skip:'order_not_on_website'};
 const current=String(order.status||'').toLowerCase().trim();
 if(CLOSED.has(current))return {skip:'order_closed'};
 const sets=[],params=[],events=[],changes=[];
 const name=clean(staffName)||'Staff';
 const wanted=status?String(status).toLowerCase():null;
 if(wanted&&Object.hasOwn(STATUS_STEP,wanted)&&wanted!==current){
  const from=Object.hasOwn(STATUS_STEP,current)?STATUS_STEP[current]:-1;
  if(from>=0&&STATUS_STEP[wanted]>from){
   sets.push('status = ?');params.push(wanted);
   if(wanted==='shipped'||wanted==='delivered')sets.push("shipped_at = COALESCE(shipped_at, datetime('now'))");
   if(wanted==='delivered')sets.push("delivered_at = COALESCE(delivered_at, datetime('now'))");
   events.push({type:'status',message:`Status changed from ${current||'new'} to ${wanted}`,user:name});
   changes.push('status');
  }
 }
 const number=clean(trackingNumber),company=clean(carrier);
 if(number&&!looksLikeCard(number)&&!looksLikeCard(company)){
  const sameNumber=number===clean(order.tracking_number),sameCarrier=!company||company===clean(order.tracking_carrier);
  if(!sameNumber||!sameCarrier){
   if(company){sets.push('tracking_carrier = ?');params.push(company);}
   sets.push('tracking_number = ?');params.push(number);
   events.push({type:'tracking',message:`Tracking ${company} ${number}`.replace(/\s+/g,' ').trim(),user:name});
   changes.push('tracking');
  }
 }
 if(!sets.length)return {skip:'nothing_new'};
 sets.push("updated_at = datetime('now')");
 return {sets,params,events,changes};
}

/** Applies a staff update to the website order. Never throws: the staff save already succeeded. */
export async function syncOrderToWebsite(env,user,orderId,update={}){
 if(!customerSyncEnabled(env))return {synced:false,reason:'sync_off'};
 const id=String(orderId||'');
 if(!id||/^manual-/i.test(id))return {synced:false,reason:'manual_order'};
 try{
  const order=await env.STORE.prepare('SELECT id,status,tracking_carrier,tracking_number FROM orders WHERE id=?').bind(id).first();
  const plan=planOrderUpdate(order,update,user?.name);
  if(plan.skip)return {synced:false,reason:plan.skip};
  // Guarded on the status we read, so a change made on the website meanwhile is not overwritten.
  const write=env.STORE.prepare(`UPDATE orders SET ${plan.sets.join(', ')} WHERE id = ? AND COALESCE(status,'') = ?`).bind(...plan.params,id,String(order.status??''));
  const result=await env.STORE.batch([write]);
  if(!result?.[0]?.meta?.changes)return {synced:false,reason:'order_changed_on_website'};
  if(plan.events.length)await env.STORE.batch(plan.events.map(event=>env.STORE.prepare('INSERT INTO order_events (id, order_id, type, message, user_name) VALUES (?, ?, ?, ?, ?)').bind(crypto.randomUUID(),id,event.type,event.message,event.user)));
  return {synced:true,changes:plan.changes};
 }catch(error){
  console.error(JSON.stringify({event:'customer_sync_failed',orderId:id,message:String(error?.message||error).slice(0,200)}));
  return {synced:false,reason:'website_unavailable'};
 }
}

/** Sync from the order's Shipping worksheet (carrier, PRO / tracking number, delivery status). */
export async function syncShippingWorksheet(env,user,orderId,fields={},{status=null}={}){
 return syncOrderToWebsite(env,user,orderId,{status:status||statusFromDelivery(fields.delivery_status),carrier:fields.carrier,trackingNumber:fields.pro_number});
}

/** Sync after a pipeline move to Shipped or Delivered, adding the tracking saved on the order desk. */
export async function syncStageMove(env,user,orderId,stage){
 if(!['shipped','delivered'].includes(stage)||!customerSyncEnabled(env))return {synced:false,reason:'sync_off'};
 let fields={};
 try{const sheet=await env.OPS.prepare('SELECT fields_json FROM ops_order_worksheets WHERE order_id=?').bind(String(orderId)).first();fields=sheet?.fields_json?JSON.parse(sheet.fields_json):{};}catch{fields={};}
 return syncShippingWorksheet(env,user,orderId,fields&&typeof fields==='object'?fields:{},{status:stage});
}

/** What the staff screen says after a save, in plain words. */
export function syncMessage(result){
 if(!result||result.reason==='sync_off'||result.reason==='manual_order')return null;
 if(result.synced)return 'The customer can now see this on their order page at auapw.com.';
 return {
  order_not_on_website:'This order is not on the website, so the customer page was not changed.',
  order_closed:'This order is cancelled or refunded on the website, so the customer page was not changed.',
  nothing_new:null,
  order_changed_on_website:'The order changed on the website at the same moment. Save again to update the customer page.',
  website_unavailable:'Saved here, but the customer page could not be updated just now. Save again in a minute.',
 }[result.reason]??null;
}
