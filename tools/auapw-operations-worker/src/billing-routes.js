/** Signed-in API routes for quotes & invoices (/api/billing/*), the finance books (/api/books/*) and agent rules
 * & alerts (/api/compliance/*). The portal's sign-in and CSRF checks run before these. Returns null when the path
 * is not one of these routes. */
import { billingAccess, billingMeta, createQuote, listQuotes, getQuote, sendQuote, voidQuote, convertQuote, listBillingInvoices, getBillingInvoice, saveInvoiceOptions,
 sendBrandedInvoice, newInvoiceLink, recordIdCheck, startPhoneCharge, checkInvoicePayment, listSettings, proposeSetting, decideSetting } from './billing.js';
import { dailyBooks, importBankStatement, listBankLines, bankLineCandidates, updateBankLine } from './finance-books.js';
import { myCompliance, teamCompliance, reviewCompliance } from './compliance.js';

export async function handleBillingApi(request,env,user,url,{json,body,headers}){
 const path=url.pathname,method=request.method,origin=url.origin;
 const jsonBody=async(max=32768,label='request')=>{if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')){const e=new Error(`Send a JSON ${label}.`);e.status=415;throw e;}return body(request,max);};
 const ok=value=>json(value,200,headers),wrong=message=>json({error:message},405,headers);

 if(path==='/api/billing/meta'){if(method!=='GET')return wrong('Use GET.');return ok({...billingMeta(env),access:await billingAccess(env,user)});}
 if(path==='/api/billing/quotes'){if(method==='GET')return ok(await listQuotes(env,user,url.searchParams));if(method!=='POST')return wrong('Use the quote form.');return ok(await createQuote(env,user,await jsonBody(32768,'quote')));}
 {const m=/^\/api\/billing\/quotes\/([a-f0-9-]{36})(?:\/(send|void|convert))?$/i.exec(path);if(m){
  if(!m[2]){if(method!=='GET')return wrong('Use the quote buttons.');return ok(await getQuote(env,user,m[1]));}
  if(method!=='POST')return wrong('Use the quote buttons.');const input=await jsonBody(4096,'quote action');
  if(m[2]==='send')return ok(await sendQuote(env,user,m[1],input,{origin}));if(m[2]==='void')return ok(await voidQuote(env,user,m[1]));return ok(await convertQuote(env,user,m[1],input));}}
 if(path==='/api/billing/invoices'){if(method!=='GET')return wrong('Invoices are created from a quote or on the finance desk.');return ok(await listBillingInvoices(env,user,url.searchParams));}
 {const m=/^\/api\/billing\/invoices\/([a-f0-9-]{36})(?:\/(options|send|link|id-check|phone-charge|check-payment))?$/i.exec(path);if(m){
  if(!m[2]){if(method!=='GET')return wrong('Use the invoice buttons.');return ok(await getBillingInvoice(env,user,m[1]));}
  if(method!=='POST')return wrong('Use the invoice buttons.');const input=await jsonBody(8192,'invoice action');
  switch(m[2]){
   case 'options':return ok(await saveInvoiceOptions(env,user,m[1],input));
   case 'send':return ok(await sendBrandedInvoice(env,user,m[1],input,{origin}));
   case 'link':return ok(await newInvoiceLink(env,user,m[1],{origin}));
   case 'id-check':return ok(await recordIdCheck(env,user,m[1],input));
   case 'phone-charge':return ok(await startPhoneCharge(env,user,m[1],{origin}));
   default:return ok(await checkInvoicePayment(env,user,m[1]));
  }}}
 if(path==='/api/billing/settings'){if(method==='GET')return ok(await listSettings(env,user));if(method!=='POST')return wrong('Use the payment settings form.');return ok(await proposeSetting(env,user,await jsonBody(8192,'payment setting')));}
 {const m=/^\/api\/billing\/settings\/([a-f0-9-]{36})\/decide$/i.exec(path);if(m){if(method!=='POST')return wrong('Use Approve or Reject.');return ok(await decideSetting(env,user,m[1],await jsonBody(1024,'decision')));}}

 if(path==='/api/books/daily'){if(method!=='GET')return wrong('Use GET.');return ok(await dailyBooks(env,user,url.searchParams));}
 if(path==='/api/books/import'){if(method!=='POST')return wrong('Use the bank statement import.');return ok(await importBankStatement(env,user,await jsonBody(1600000,'bank statement')));}
 if(path==='/api/books/lines'){if(method!=='GET')return wrong('Use GET.');return ok(await listBankLines(env,user,url.searchParams));}
 {const m=/^\/api\/books\/lines\/([a-f0-9-]{36})(\/candidates)?$/i.exec(path);if(m){
  if(m[2]){if(method!=='GET')return wrong('Use GET.');return ok(await bankLineCandidates(env,user,m[1]));}
  if(method!=='POST')return wrong('Use the bank line buttons.');return ok(await updateBankLine(env,user,m[1],await jsonBody(8192,'bank line update')));}}

 if(path==='/api/compliance/mine'){if(method!=='GET')return wrong('Use GET.');return ok(await myCompliance(env,user));}
 if(path==='/api/compliance/team'){if(method!=='GET')return wrong('Use GET.');return ok(await teamCompliance(env,user));}
 if(path==='/api/compliance/review'){if(method!=='POST')return wrong('Use the Reviewed button.');return ok(await reviewCompliance(env,user,await jsonBody(2048,'review')));}
 return null;
}
