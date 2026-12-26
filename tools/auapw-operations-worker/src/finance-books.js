/** Finance books: daily sales, money in and money out, and matching the bank statement to the CRM.
 *
 * - Sales: invoices issued that day (void ones left out).
 * - Money in (CRM): payments recorded on invoices that day, by method. Card payments confirmed by Authorize.Net
 *   are recorded automatically.
 * - Bank: lines from a bank statement file (CSV) that finance imports. Credits are money in, debits are money out.
 *   Each bank credit is matched to one or more CRM payments; anything left unmatched is flagged.
 *
 * Descriptions are saved with long digit runs masked, so account numbers in a bank memo are never stored.
 * Finance team members, managers and administrators only. OPS only.
 */
import { financeAccess } from './finance.js';
import { money } from './billing-pages.js';

export const BANK_CATEGORIES=Object.freeze({customer_payment:'Customer payment',card_settlement:'Card deposit (Authorize.Net)',yard_purchase:'Yard / part purchase',shipping:'Shipping / freight',refund:'Refund to customer',chargeback:'Chargeback',processor_fee:'Processor fee',payroll:'Payroll',rent_utilities:'Rent & utilities',tax:'Tax',owner_transfer:'Owner transfer',other:'Other'});
const MAX_LINES=2000,MATCH_DAYS_BEFORE=2,MATCH_DAYS_AFTER=7,DAY=86400000;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function issue(message,status=400,code='BOOKS_INVALID_REQUEST'){const e=new Error(message);e.status=status;e.code=code;e.billing=true;throw e;}
async function q(env,sql,params=[],mode='all'){
 if(typeof env?.OPS?.prepare!=='function')issue('Finance storage is not connected.',503,'BOOKS_STORAGE_UNAVAILABLE');
 try{const s=env.OPS.prepare(sql).bind(...params);if(mode==='first')return await s.first();if(mode==='run')return await s.run();return (await s.all()).results||[];}
 catch{issue('Finance storage could not be reached. An administrator may need to apply billing-schema.sql.',503,'BOOKS_STORAGE_UNAVAILABLE');}
}
async function requireBooks(env,user){const access=await financeAccess(env,user);if(!access.canUse)issue('The books are for the finance team, managers and administrators.',403,'BOOKS_FORBIDDEN');return access;}
const iso=()=>new Date().toISOString();
const isDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'));
const addDays=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
export const maskDigits=text=>String(text||'').replace(/\d[\d -]{4,}\d/g,run=>{const digits=run.replace(/\D/g,'');return digits.length>=6?'••'+digits.slice(-4):run;}).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,300);

/* ---------------------------------------------------------------- daily totals */
export async function dailyBooks(env,user,params){
 await requireBooks(env,user);
 const to=isDate(params.get('to'))?params.get('to'):iso().slice(0,10),from=isDate(params.get('from'))?params.get('from'):addDays(to,-13);
 if(from>to)issue('The start date must be before the end date.');if(Date.parse(to)-Date.parse(from)>92*DAY)issue('Pick 92 days or fewer.');
 const [sales,incoming,bank,unmatched]=await Promise.all([
  q(env,"SELECT substr(created_at,1,10) AS d,count(*) AS n,COALESCE(sum(total_cents),0) AS c FROM ops_invoices WHERE status<>'void' AND substr(created_at,1,10) BETWEEN ? AND ? GROUP BY d",[from,to]),
  q(env,'SELECT received_at AS d,method,count(*) AS n,COALESCE(sum(amount_cents),0) AS c FROM ops_invoice_payments WHERE received_at BETWEEN ? AND ? GROUP BY d,method',[from,to]),
  q(env,"SELECT posted_date AS d,COALESCE(sum(CASE WHEN amount_cents>0 THEN amount_cents END),0) AS i,COALESCE(sum(CASE WHEN amount_cents<0 THEN -amount_cents END),0) AS o,count(*) AS n FROM ops_bank_lines WHERE posted_date BETWEEN ? AND ? AND match_status<>'ignored' GROUP BY d",[from,to]).catch(()=>null),
  q(env,"SELECT posted_date AS d,count(*) AS n FROM ops_bank_lines WHERE posted_date BETWEEN ? AND ? AND match_status='unmatched' AND amount_cents>0 GROUP BY d",[from,to]).catch(()=>null)]);
 const days=new Map();for(let d=to;d>=from;d=addDays(d,-1))days.set(d,{date:d,salesCents:0,invoices:0,crmInCents:0,crmByMethod:{},bankInCents:0,bankOutCents:0,bankLines:0,unmatchedCredits:0});
 for(const r of sales)if(days.has(r.d)){const x=days.get(r.d);x.salesCents=Number(r.c);x.invoices=Number(r.n);}
 for(const r of incoming)if(days.has(r.d)){const x=days.get(r.d);x.crmInCents+=Number(r.c);x.crmByMethod[r.method]=(x.crmByMethod[r.method]||0)+Number(r.c);}
 for(const r of bank||[])if(days.has(r.d)){const x=days.get(r.d);x.bankInCents=Number(r.i);x.bankOutCents=Number(r.o);x.bankLines=Number(r.n);}
 for(const r of unmatched||[])if(days.has(r.d))days.get(r.d).unmatchedCredits=Number(r.n);
 const list=[...days.values()],sum=k=>list.reduce((s,x)=>s+x[k],0);
 return {from,to,bankReady:bank!==null,days:list,totals:{salesCents:sum('salesCents'),invoices:sum('invoices'),crmInCents:sum('crmInCents'),bankInCents:sum('bankInCents'),bankOutCents:sum('bankOutCents'),unmatchedCredits:sum('unmatchedCredits')},categories:BANK_CATEGORIES};
}

/* ---------------------------------------------------------------- bank statement import */
/** Splits CSV text into rows of cells (quoted fields, commas and newlines inside quotes). */
export function parseCsv(textValue){
 const out=[];let row=[],cell='',quoted=false;
 for(let i=0;i<textValue.length;i++){const ch=textValue[i];
  if(quoted){if(ch==='"'){if(textValue[i+1]==='"'){cell+='"';i++;}else quoted=false;}else cell+=ch;continue;}
  if(ch==='"')quoted=true;else if(ch===','){row.push(cell);cell='';}else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&textValue[i+1]==='\n')i++;row.push(cell);if(row.some(c=>c.trim()))out.push(row);row=[];cell='';}else cell+=ch;}
 row.push(cell);if(row.some(c=>c.trim()))out.push(row);return out;
}
function parseDate(value){
 const v=String(value||'').trim();let m;
 if((m=/^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v)))return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
 if((m=/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v))){const y=m[3].length===2?'20'+m[3]:m[3];return `${y}-${m[1].padStart(2,'0')}-${m[2].padStart(2,'0')}`;}
 return '';
}
function parseAmount(value){
 let v=String(value||'').trim();if(!v)return null;const negative=/^\(.*\)$/.test(v)||/^-/.test(v)||/-$/.test(v);
 v=v.replace(/[()$,\s+-]/g,'');if(!/^\d+(\.\d{1,2})?$/.test(v))return null;const [w,f='']=v.split('.');const c=Number(w)*100+Number((f+'00').slice(0,2));return negative?-c:c;
}
/** Finds the date, description and amount (or debit/credit) columns from the header row of a bank export. */
export function detectColumns(header){
 const h=header.map(x=>String(x||'').trim().toLowerCase()),find=(...names)=>h.findIndex(x=>names.some(n=>x===n||x.includes(n)));
 const date=find('posting date','post date','transaction date','date'),description=find('description','memo','details','payee','name','narrative');
 const amount=h.findIndex(x=>x==='amount'||x==='transaction amount'||x==='amount (usd)'),debit=find('debit','withdrawal','money out','payments'),credit=find('credit','deposit','money in');
 if(date<0||(amount<0&&(debit<0||credit<0)))return null;return {date,description,amount,debit,credit};
}
export async function importBankStatement(env,user,input){
 await requireBooks(env,user);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['requestId','accountLabel','fileName','csv'].includes(k)))issue('The import contains unsupported fields.');
 if(typeof input.requestId!=='string'||!UUID.test(input.requestId))issue('Start a new import and try again.');
 const accountLabel=typeof input.accountLabel==='string'?input.accountLabel.trim().slice(0,60):'';if(!accountLabel)issue('Name the bank account, for example "Chase business checking".');
 if(/\d{6,}/.test(accountLabel))issue('Name the account without its account number.');
 if(typeof input.csv!=='string'||!input.csv.trim())issue('Choose the bank statement file (CSV).');if(input.csv.length>1500000)issue('The file is too large. Export a shorter date range.');
 const prior=await q(env,'SELECT id,line_count,skipped_count FROM ops_bank_imports WHERE request_id=?',[input.requestId.toLowerCase()],'first');if(prior)return {ok:true,duplicate:true,importId:prior.id,added:prior.line_count,skipped:prior.skipped_count};
 const table=parseCsv(input.csv.replace(/^﻿/,''));let headerAt=table.findIndex(r=>detectColumns(r));if(headerAt<0)issue('The file needs a header row with a date column and either an amount column or debit and credit columns.');
 const cols=detectColumns(table[headerAt]),rowsIn=table.slice(headerAt+1);if(rowsIn.length>MAX_LINES)issue(`Import up to ${MAX_LINES} lines at a time.`);
 const importId=crypto.randomUUID(),now=iso(),seen=new Map(),statements=[];let skipped=0,added=0;
 const lines=[];
 for(const r of rowsIn){
  const date=parseDate(r[cols.date]);let amount=cols.amount>=0?parseAmount(r[cols.amount]):null;
  if(cols.amount<0){const d=parseAmount(r[cols.debit]),c=parseAmount(r[cols.credit]);amount=c?Math.abs(c):d?-Math.abs(d):null;}
  if(!date||!amount){skipped++;continue;}
  const description=maskDigits(cols.description>=0?r[cols.description]:'');
  const base=`${accountLabel}|${date}|${amount}|${description}`,n=(seen.get(base)||0)+1;seen.set(base,n);
  lines.push({date,amount,description,fingerprint:await sha256(`${base}|${n}`)});
 }
 const existing=new Set();
 for(let i=0;i<lines.length;i+=50){const chunk=lines.slice(i,i+50).map(l=>l.fingerprint);for(const r of await q(env,'SELECT fingerprint FROM ops_bank_lines WHERE fingerprint IN (SELECT value FROM json_each(?))',[JSON.stringify(chunk)]))existing.add(r.fingerprint);}
 for(const l of lines){if(existing.has(l.fingerprint)){skipped++;continue;}added++;
  statements.push(env.OPS.prepare('INSERT INTO ops_bank_lines(id,import_id,account_label,fingerprint,posted_date,description,amount_cents,category,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),importId,accountLabel,l.fingerprint,l.date,l.description,l.amount,guessCategory(l.description,l.amount),now));}
 await env.OPS.prepare('INSERT INTO ops_bank_imports(id,request_id,account_label,file_name,line_count,skipped_count,imported_by,imported_by_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(importId,input.requestId.toLowerCase(),accountLabel,String(input.fileName||'').slice(0,120),added,skipped,user.id,String(user.name||'').slice(0,160),now).run();
 for(let i=0;i<statements.length;i+=100)await env.OPS.batch(statements.slice(i,i+100));
 const matched=await autoMatch(env,user);
 return {ok:true,importId,added,skipped,matched};
}
async function sha256(value){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');}
export function guessCategory(description,amount){
 const d=String(description).toLowerCase();
 if(amount>0&&/authorize\.?net|auth net|merchant dep|bankcard|deposit.*card/.test(d))return 'card_settlement';
 if(amount>0&&/zelle|wire in|incoming wire|ach credit|mobile deposit|check deposit|deposit/.test(d))return 'customer_payment';
 if(amount<0&&/authorize\.?net.*fee|merchant fee|discount fee|processing fee/.test(d))return 'processor_fee';
 if(amount<0&&/chargeback|dispute/.test(d))return 'chargeback';
 if(amount<0&&/refund/.test(d))return 'refund';
 if(amount<0&&/fedex|ups|usps|freight|uship|xpo|estes|r\+l|shipping/.test(d))return 'shipping';
 if(amount<0&&/payroll|gusto|adp|paychex/.test(d))return 'payroll';
 if(amount<0&&/irs|tax/.test(d))return 'tax';
 return '';
}

/* ---------------------------------------------------------------- matching */
async function candidatePayments(env,line){
 return q(env,`SELECT p.id,p.invoice_id,p.method,p.amount_cents,p.reference,p.received_at,i.number,i.customer_name FROM ops_invoice_payments p JOIN ops_invoices i ON i.id=p.invoice_id
  WHERE p.received_at BETWEEN ? AND ? AND NOT EXISTS(SELECT 1 FROM ops_bank_lines b,json_each(b.matched_payment_ids) j WHERE b.match_status='matched' AND j.value=p.id) ORDER BY abs(p.amount_cents-?),p.received_at LIMIT 50`,
  [addDays(line.posted_date,-MATCH_DAYS_AFTER),addDays(line.posted_date,MATCH_DAYS_BEFORE),line.amount_cents]);
}
/** Matches each unmatched bank credit to the one CRM payment with the same amount near that date. Card deposits
 * usually combine several card payments, so those are left for finance to match by hand. */
export async function autoMatch(env,user){
 const credits=await q(env,"SELECT * FROM ops_bank_lines WHERE match_status='unmatched' AND amount_cents>0 ORDER BY posted_date DESC LIMIT 500");let matched=0;const used=new Set();
 for(const line of credits){
  const exact=(await candidatePayments(env,line)).filter(p=>p.amount_cents===line.amount_cents&&!used.has(p.id));
  if(exact.length!==1)continue;used.add(exact[0].id);
  await q(env,"UPDATE ops_bank_lines SET match_status='matched',matched_payment_ids=?,matched_by=?,category=CASE WHEN category='' THEN 'customer_payment' ELSE category END,updated_at=? WHERE id=? AND match_status='unmatched'",[JSON.stringify([exact[0].id]),'auto',iso(),line.id],'run');matched++;
 }
 return matched;
}
export async function listBankLines(env,user,params){
 await requireBooks(env,user);
 const status=params.get('status')||'',from=isDate(params.get('from'))?params.get('from'):'0000-01-01',to=isDate(params.get('to'))?params.get('to'):'9999-12-31',direction=params.get('direction')||'';
 if(status&&!['unmatched','matched','ignored'].includes(status))issue('Choose a valid match status.');
 const where=['posted_date BETWEEN ? AND ?'],values=[from,to];if(status){where.push('match_status=?');values.push(status);}if(direction==='in')where.push('amount_cents>0');if(direction==='out')where.push('amount_cents<0');
 const list=await q(env,`SELECT * FROM ops_bank_lines WHERE ${where.join(' AND ')} ORDER BY posted_date DESC,amount_cents DESC LIMIT 300`,values);
 const imports=await q(env,'SELECT id,account_label,file_name,line_count,skipped_count,imported_by_name,created_at FROM ops_bank_imports ORDER BY created_at DESC LIMIT 10');
 return {rows:list.map(l=>{let ids=[];try{ids=JSON.parse(l.matched_payment_ids);}catch{}return {id:l.id,account:l.account_label,date:l.posted_date,description:l.description,amountCents:l.amount_cents,category:l.category,status:l.match_status,paymentIds:ids,matchedBy:l.matched_by==='auto'?'Automatic':l.matched_by?'Finance':'',note:l.note};}),
  imports:imports.map(i=>({id:i.id,account:i.account_label,fileName:i.file_name,added:i.line_count,skipped:i.skipped_count,byName:i.imported_by_name,at:i.created_at})),categories:BANK_CATEGORIES};
}
export async function bankLineCandidates(env,user,lineId){
 await requireBooks(env,user);if(!UUID.test(lineId))issue('Bank line not found.',404,'BOOKS_NOT_FOUND');
 const line=await q(env,'SELECT * FROM ops_bank_lines WHERE id=?',[lineId],'first');if(!line)issue('Bank line not found.',404,'BOOKS_NOT_FOUND');
 return {payments:(await candidatePayments(env,line)).map(p=>({id:p.id,invoiceId:p.invoice_id,invoiceNumber:p.number,customerName:p.customer_name,method:p.method,amountCents:p.amount_cents,reference:p.reference,receivedAt:p.received_at}))};
}
/** Finance matches a line to payments (amounts must add up), ignores it, or sets its category and note. */
export async function updateBankLine(env,user,lineId,input){
 await requireBooks(env,user);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['action','paymentIds','category','note'].includes(k)))issue('This request contains unsupported fields.');
 if(!UUID.test(lineId))issue('Bank line not found.',404,'BOOKS_NOT_FOUND');
 const line=await q(env,'SELECT * FROM ops_bank_lines WHERE id=?',[lineId],'first');if(!line)issue('Bank line not found.',404,'BOOKS_NOT_FOUND');
 const now=iso(),note=typeof input.note==='string'?maskDigits(input.note).slice(0,300):line.note;
 if(input.action==='match'){
  if(line.amount_cents<=0)issue('Only money coming in is matched to customer payments. Set a category for money going out.');
  const ids=Array.isArray(input.paymentIds)?[...new Set(input.paymentIds)]:[];if(!ids.length||ids.length>50||ids.some(x=>typeof x!=='string'||!UUID.test(x)))issue('Choose the payments this deposit covers.');
  const pays=await q(env,`SELECT p.id,p.amount_cents FROM ops_invoice_payments p WHERE p.id IN (SELECT value FROM json_each(?)) AND NOT EXISTS(SELECT 1 FROM ops_bank_lines b,json_each(b.matched_payment_ids) j WHERE b.match_status='matched' AND b.id<>? AND j.value=p.id)`,[JSON.stringify(ids),line.id]);
  if(pays.length!==ids.length)issue('One of those payments is already matched to another bank line. Reload and try again.',409,'BOOKS_CHANGED');
  const total=pays.reduce((s,p)=>s+p.amount_cents,0),fees=total-line.amount_cents;
  if(fees<0||fees>Math.max(5000,Math.round(total*0.05)))issue(`The payments add up to ${money(total)} but the deposit is ${money(line.amount_cents)}. Pick payments that add up (card deposits may be up to 5% less for processor fees).`,409,'BOOKS_AMOUNT_MISMATCH');
  await q(env,"UPDATE ops_bank_lines SET match_status='matched',matched_payment_ids=?,matched_by=?,category=CASE WHEN category='' THEN ? ELSE category END,note=?,updated_at=? WHERE id=?",[JSON.stringify(ids),user.id,ids.length>1?'card_settlement':'customer_payment',fees?`${note} Fees ${money(fees)}`.trim().slice(0,300):note,now,line.id],'run');
 }else if(input.action==='ignore'||input.action==='unmatch'){
  await q(env,"UPDATE ops_bank_lines SET match_status=?,matched_payment_ids='[]',matched_by=?,note=?,updated_at=? WHERE id=?",[input.action==='ignore'?'ignored':'unmatched',user.id,note,now,line.id],'run');
 }else if(input.action==='category'){
  if(!Object.hasOwn(BANK_CATEGORIES,input.category))issue('Choose a category.');
  await q(env,'UPDATE ops_bank_lines SET category=?,note=?,updated_at=? WHERE id=?',[input.category,note,now,line.id],'run');
 }else issue('Choose match, ignore, unmatch or category.');
 return {ok:true};
}
