// Public page an invited team member opens from their email. The token stays in the URL fragment,
// so it is never sent in a page request or written to request logs; the script posts it to the API.
export function renderInvitePage(nonce){
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Join the AUAPW operations portal</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:linear-gradient(160deg,#0f172a,#1e293b 55%,#334155);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#0f172a;padding:20px}
main{width:100%;max-width:420px;background:#f8fafc;border-radius:16px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.35)}
h1{font-size:1.35rem;margin:0 0 6px}p{margin:0 0 14px;color:#334155}label{display:block;font-weight:600;margin:14px 0 6px}
input{width:100%;padding:11px 12px;border:1px solid #94a3b8;border-radius:10px;font:inherit}input:focus{outline:3px solid #f59e0b;outline-offset:1px}
button,a.btn{display:block;width:100%;margin-top:18px;padding:12px;border:0;border-radius:10px;background:#b45309;color:#fff;font:600 1rem inherit;text-align:center;text-decoration:none;cursor:pointer}
button[disabled]{opacity:.6;cursor:wait}.msg{margin-top:14px;padding:10px 12px;border-radius:10px;background:#fee2e2;color:#7f1d1d}.ok{background:#dcfce7;color:#14532d}.hint{font-size:.9rem;color:#475569}[hidden]{display:none!important}
</style></head><body><main>
<h1>Join the AUAPW operations portal</h1>
<p id="intro">Checking your invitation…</p>
<form id="form" hidden novalidate>
 <p class="hint" id="who"></p>
 <label for="pw">Choose a password</label><input id="pw" type="password" autocomplete="new-password" minlength="12" maxlength="200" required>
 <label for="pw2">Type it again</label><input id="pw2" type="password" autocomplete="new-password" minlength="12" maxlength="200" required>
 <p class="hint">At least 12 characters with two kinds of characters (letters, numbers or symbols). Avoid your name, the company name and common words.</p>
 <button id="go" type="submit">Create my account</button>
</form>
<div id="msg" class="msg" role="alert" hidden></div>
<a id="signin" class="btn" href="/" hidden>Go to sign in</a>
</main>
<script nonce="${nonce}">
(()=>{const $=id=>document.getElementById(id),token=(location.hash||'').slice(1);history.replaceState(null,'',location.pathname);
const show=(text,ok)=>{const m=$('msg');m.textContent=text;m.className=ok?'msg ok':'msg';m.hidden=false;};
const post=async(path,data)=>{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),credentials:'same-origin'});let j={};try{j=await r.json();}catch{}if(!r.ok)throw new Error(j.error||'Something went wrong. Try again.');return j;};
if(!/^[a-f0-9]{64}$/.test(token)){$('intro').textContent='This invitation link is incomplete. Open the full link from your email.';$('signin').hidden=false;return;}
post('/api/invites/check',{token}).then(info=>{$('intro').textContent='Hello '+info.name+'. You are joining as '+info.dashboard+'.';$('who').textContent='Your sign-in email: '+info.email;$('form').hidden=false;$('pw').focus();})
 .catch(e=>{$('intro').textContent='';show(e.message);$('signin').hidden=false;});
$('form').addEventListener('submit',async ev=>{ev.preventDefault();const a=$('pw').value,b=$('pw2').value;if(a.length<12){show('Use at least 12 characters.');return;}if(a!==b){show('The two passwords do not match.');return;}
 $('go').disabled=true;try{const done=await post('/api/invites/accept',{token,password:a});$('form').hidden=true;$('intro').textContent='';show(done.message,true);$('signin').hidden=false;}catch(e){show(e.message);}finally{$('go').disabled=false;$('pw').value='';$('pw2').value='';}});
})();
</script></body></html>`;
}
