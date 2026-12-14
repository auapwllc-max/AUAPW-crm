/** Card gateway: Authorize.Net Accept Hosted.
 *
 * The card is always typed on Authorize.Net's own secure payment page, by the customer (online) or by a finance
 * team member on the phone with the customer (phone order). This worker never sees, receives or stores a card
 * number or security code. It asks Authorize.Net for a one-time page token for a fixed amount and invoice number,
 * then confirms the result with Authorize.Net's API (from a signed webhook or a "Check payment" request).
 *
 * Worker secrets (never returned or logged):
 *  AUTHNET_API_LOGIN_ID, AUTHNET_TRANSACTION_KEY  API credentials from Account > Settings > API Credentials & Keys
 *  AUTHNET_SIGNATURE_KEY                          Signature key, used to check webhook signatures
 *  AUTHNET_MODE                                   'production' (default) or 'sandbox'
 *
 * API reference: https://developer.authorize.net/api/reference/ (getHostedPaymentPageRequest,
 * getTransactionDetailsRequest, getUnsettledTransactionListRequest) and the Webhooks guide (X-ANET-Signature,
 * HMAC-SHA512 of the request body with the signature key).
 */
export const AUTHNET_SECRETS=Object.freeze(['AUTHNET_API_LOGIN_ID','AUTHNET_TRANSACTION_KEY','AUTHNET_SIGNATURE_KEY']);
const ENDPOINTS=Object.freeze({
 production:{api:'https://api.authorize.net/xml/v1/request.api',page:'https://accept.authorize.net/payment/payment'},
 sandbox:{api:'https://apitest.authorize.net/xml/v1/request.api',page:'https://test.authorize.net/payment/payment'},
});
export const GATEWAY_PAGE_ORIGINS=Object.freeze(['https://accept.authorize.net','https://test.authorize.net']);

function issue(message,status=502,code='GATEWAY_FAILED'){const e=new Error(message);e.status=status;e.code=code;e.billing=true;throw e;}
export function authnetMode(env){return env?.AUTHNET_MODE==='sandbox'?'sandbox':'production';}
export function authnetConfigured(env){return typeof env?.AUTHNET_API_LOGIN_ID==='string'&&env.AUTHNET_API_LOGIN_ID.length>=4&&typeof env?.AUTHNET_TRANSACTION_KEY==='string'&&env.AUTHNET_TRANSACTION_KEY.length>=8;}
export function authnetStatus(env){return {gateway:'Authorize.Net',configured:authnetConfigured(env),webhooks:typeof env?.AUTHNET_SIGNATURE_KEY==='string'&&env.AUTHNET_SIGNATURE_KEY.length>=16,mode:authnetMode(env)};}
const auth=env=>({name:env.AUTHNET_API_LOGIN_ID,transactionKey:env.AUTHNET_TRANSACTION_KEY});
const dollars=cents=>(Math.round(Number(cents))/100).toFixed(2);
const toCents=value=>Math.round(Number(value||0)*100);

/** One JSON call to the Authorize.Net API. Its JSON answers can start with a byte-order mark. */
async function call(env,payload,fetcher=fetch){
 if(!authnetConfigured(env))issue('Card payments are not set up yet. An administrator must add the Authorize.Net API keys.',503,'GATEWAY_NOT_CONFIGURED');
 let response;
 try{response=await fetcher(ENDPOINTS[authnetMode(env)].api,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});}
 catch{issue('Authorize.Net could not be reached. Try again in a minute.');}
 const text=(await response.text().catch(()=>'')).replace(/^﻿/,'');
 let data;try{data=JSON.parse(text);}catch{issue('Authorize.Net sent an answer the portal could not read.');}
 if(data?.messages?.resultCode!=='Ok'){
  const code=String(data?.messages?.message?.[0]?.code||'');
  console.error(JSON.stringify({event:'authnet_error',code:code.slice(0,20)}));
  issue(code==='E00007'?'Authorize.Net refused the API keys. An administrator must check them.':'Authorize.Net did not accept the request.',502,'GATEWAY_REFUSED');
 }
 return data;
}

/** Asks for a one-time token for Authorize.Net's secure payment page.
 *  channel 'online': the customer pays from their invoice page. 'phone': a finance team member types the card
 *  the customer reads out, after the customer approved the invoice and the ID check passed. */
export async function hostedPaymentToken(env,{amountCents,invoiceNumber,description,customerEmail,returnUrl,cancelUrl,channel},fetcher=fetch){
 if(!Number.isSafeInteger(amountCents)||amountCents<=0)issue('The amount to charge is not valid.',400,'GATEWAY_INVALID');
 const settings=[
  {settingName:'hostedPaymentReturnOptions',settingValue:JSON.stringify({showReceipt:true,url:returnUrl,urlText:'Back to the invoice',cancelUrl,cancelUrlText:'Cancel'})},
  {settingName:'hostedPaymentButtonOptions',settingValue:JSON.stringify({text:channel==='phone'?'Charge card':'Pay now'})},
  {settingName:'hostedPaymentOrderOptions',settingValue:JSON.stringify({show:true,merchantName:'AUAPW LLC'})},
  {settingName:'hostedPaymentBillingAddressOptions',settingValue:JSON.stringify({show:true,required:true})},
  {settingName:'hostedPaymentPaymentOptions',settingValue:JSON.stringify({cardCodeRequired:true,showCreditCard:true,showBankAccount:false})},
  {settingName:'hostedPaymentSecurityOptions',settingValue:JSON.stringify({captcha:channel!=='phone'})},
 ];
 // Element order follows the Authorize.Net schema: transactionType, amount, order, customer.
 const transactionRequest={transactionType:'authCaptureTransaction',amount:dollars(amountCents),order:{invoiceNumber:String(invoiceNumber).slice(0,20),description:String(description||'').slice(0,255)}};
 if(customerEmail)transactionRequest.customer={email:String(customerEmail).slice(0,255)};
 const data=await call(env,{getHostedPaymentPageRequest:{merchantAuthentication:auth(env),refId:String(invoiceNumber).slice(0,20),transactionRequest,hostedPaymentSettings:{setting:settings}}},fetcher);
 if(typeof data.token!=='string'||!data.token)issue('Authorize.Net did not return a payment page.');
 return {token:data.token,pageUrl:ENDPOINTS[authnetMode(env)].page};
}

/** Reads one transaction from Authorize.Net. Keeps only what the portal needs: never the card number. */
export async function transactionDetails(env,transId,fetcher=fetch){
 if(typeof transId!=='string'||!/^\d{1,20}$/.test(transId))issue('Not a valid transaction ID.',400,'GATEWAY_INVALID');
 const data=await call(env,{getTransactionDetailsRequest:{merchantAuthentication:auth(env),transId}},fetcher);
 return normalizeTransaction(data.transaction);
}
export function normalizeTransaction(t){
 const card=t?.payment?.creditCard||{},masked=String(card.cardNumber||''),last4=/(\d{4})$/.exec(masked)?.[1]||'';
 const name=[t?.billTo?.firstName,t?.billTo?.lastName].filter(Boolean).join(' ').trim().slice(0,160);
 const responseCode=Number(t?.responseCode);
 return {transactionId:String(t?.transId||''),invoiceNumber:String(t?.order?.invoiceNumber||''),amountCents:toCents(t?.settleAmount??t?.authAmount),status:String(t?.transactionStatus||'').slice(0,40),
  approved:responseCode===1&&!/declined|error|voided|expired|fds/i.test(String(t?.transactionStatus||'')),cardBrand:String(card.cardType||'').slice(0,30),cardLast4:last4,billingName:name,submittedAt:String(t?.submitTimeUTC||'')};
}

/** Recent unsettled transactions for one invoice number: the fallback when no webhook arrived. */
export async function findTransactionsForInvoice(env,invoiceNumber,fetcher=fetch){
 const data=await call(env,{getUnsettledTransactionListRequest:{merchantAuthentication:auth(env),sorting:{orderBy:'submitTimeUTC',orderDescending:true},paging:{limit:'100',offset:'1'}}},fetcher);
 return (data.transactions||[]).filter(t=>String(t.invoiceNumber||'')===String(invoiceNumber)).map(t=>String(t.transId)).filter(id=>/^\d{1,20}$/.test(id)).slice(0,10);
}

/** Checks the X-ANET-Signature header: "sha512=" + uppercase hex HMAC-SHA512 of the raw body with the signature key. */
export async function verifyWebhookSignature(env,rawBody,header){
 const keyText=env?.AUTHNET_SIGNATURE_KEY;
 if(typeof keyText!=='string'||keyText.length<16||typeof header!=='string')return false;
 const given=header.trim().replace(/^sha512=/i,'').toLowerCase();
 if(!/^[a-f0-9]{128}$/.test(given))return false;
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(keyText),{name:'HMAC',hash:'SHA-512'},false,['sign']);
 const mac=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(rawBody)));
 const expected=Array.from(mac,b=>b.toString(16).padStart(2,'0')).join('');
 let diff=0;for(let i=0;i<128;i++)diff|=expected.charCodeAt(i)^given.charCodeAt(i);
 return diff===0;
}

/** The transaction ID from a payment webhook, or '' for any other event. */
export function webhookTransactionId(payload){
 if(!payload||typeof payload!=='object'||!/^net\.authorize\.payment\./.test(String(payload.eventType||'')))return '';
 const id=String(payload.payload?.id||'');return /^\d{1,20}$/.test(id)?id:'';
}
