// Server-side email for the operations portal. Sends through Resend only when the worker has both
// secrets RESEND_API_KEY and CRM_EMAIL_FROM. Without them nothing leaves the worker: callers get
// status 'not_configured' and a mailto link the signed-in person can open in their own mail app.
const RESEND_URL='https://api.resend.com/emails';
export const EMAIL_LIMITS=Object.freeze({subject:200,body:10000});
const EMAIL=/^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/;

export function emailConfigured(env){return typeof env?.RESEND_API_KEY==='string'&&env.RESEND_API_KEY.length>8&&typeof env?.CRM_EMAIL_FROM==='string'&&env.CRM_EMAIL_FROM.includes('@');}
export function validEmail(value){return typeof value==='string'&&value.length>=3&&value.length<=254&&EMAIL.test(value)&&!/[\u0000-\u001f\u007f]/.test(value);}
export function mailtoLink(to,subject,body){return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(String(body).slice(0,1800))}`;}
const escapeHtml=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export function textToHtml(text){return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2933">${escapeHtml(text).replace(/\r?\n/g,'<br>')}</div>`;}

/** Send one message. A ready-made html body (branded quotes and invoices) is used when given; otherwise the text
 * is turned into simple html. Never throws for provider problems: returns {status:'sent'|'not_configured'|'failed', id?, mailto}. */
export async function sendEmail(env,{to,subject,text,html,replyTo}){
 const mailto=mailtoLink(to,subject,text);
 if(!emailConfigured(env))return {status:'not_configured',mailto};
 if(!validEmail(to))return {status:'failed',mailto};
 const payload={from:env.CRM_EMAIL_FROM,to:[to],subject:String(subject).slice(0,EMAIL_LIMITS.subject),text:String(text),html:typeof html==='string'&&html?html:textToHtml(text)};
 if(validEmail(replyTo))payload.reply_to=replyTo;
 try{
  const response=await fetch(RESEND_URL,{method:'POST',headers:{authorization:`Bearer ${env.RESEND_API_KEY}`,'content-type':'application/json'},body:JSON.stringify(payload)});
  if(!response.ok){console.error(JSON.stringify({event:'email_send_failed',status:response.status}));return {status:'failed',mailto};}
  const data=await response.json().catch(()=>({}));
  return {status:'sent',id:typeof data?.id==='string'?data.id.slice(0,120):'',mailto};
 }catch{console.error(JSON.stringify({event:'email_send_failed',status:0}));return {status:'failed',mailto};}
}
