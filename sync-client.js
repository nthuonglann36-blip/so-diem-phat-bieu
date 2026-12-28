(function(){
"use strict";
const C=window.ScoreSyncCore, raw=window.SCORE_SYNC_CONFIG||{};
const project=String(raw.url||"").replace(/\/$/,""),apiKey=raw.publishableKey||"";
const validKey=()=>{
 if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(apiKey))return true;
 try{return JSON.parse(atob(apiKey.split(".")[1].replace(/-/g,"+").replace(/_/g,"/"))).role==="anon"}catch{return false}
};
const configured=/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(project)&&validKey();
const AUTH="participation-cloud-session-v1";
let session=null,busy=false,timer,delay=0,lastStatus="",authBusy=false;
try{const s=JSON.parse(localStorage.getItem(AUTH)||"null");if(s?.project===project&&s.key&&s.owner&&s.refresh)session=s}catch{}
function setStatus(msg,kind="muted"){
 lastStatus=msg;
 const top=document.querySelector("#cloudTop");
 if(top){
  top.dataset.kind=kind;
  top.textContent=!session?"Đồng bộ thiết bị":!navigator.onLine?"Offline · đã lưu":kind==="ok"?"✓ Đã đồng bộ":kind==="pending"?"↻ Đang chờ đồng bộ":"↻ Đồng bộ thiết bị";
  top.title=msg;
 }
 for(const el of document.querySelectorAll("[data-sync-status]")){el.textContent=msg;el.dataset.kind=kind}
}
function statusText(){
 if(!configured)return "Đồng bộ chưa kết nối";
 if(!session)return "Chưa đăng nhập đồng bộ";
 if(!navigator.onLine)return "Offline · điểm vẫn được lưu";
 return lastStatus||"Đang chờ đồng bộ";
}
function authSave(s){if(s)localStorage.setItem(AUTH,JSON.stringify(s));else localStorage.removeItem(AUTH);session=s}
async function request(path,{method="POST",body,token}={}){
 const headers={apikey:apiKey,"Content-Type":"application/json"};
 if(token)headers.Authorization="Bearer "+token;
 const controller=new AbortController(),t=setTimeout(()=>controller.abort(),16000);
 try{
  const res=await fetch(project+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store",signal:controller.signal});
  const data=await res.json().catch(()=>null);
  if(!res.ok){const e=Error(res.status===401?"Phiên đăng nhập đã hết hạn hoặc thông tin đăng nhập không đúng":String(data?.msg||data?.message||data?.error_description||"Không kết nối được dịch vụ đồng bộ"));e.status=res.status;throw e}
  return data;
 }finally{clearTimeout(t)}
}
function readAuth(data){
 if(!data?.access_token||!data.refresh_token||!data.user?.id)throw Error("Hãy xác nhận email, sau đó đăng nhập.");
 return {access:data.access_token,refresh:data.refresh_token,owner:data.user.id,email:data.user.email||"",expires:Date.now()+Number(data.expires_in||3600)*1000};
}
async function token(){
 if(!session)throw Error("Hãy đăng nhập đồng bộ.");
 if(Date.now()+60000<session.expires)return session.access;
 const a=readAuth(await request("/auth/v1/token?grant_type=refresh_token",{body:{refresh_token:session.refresh}}));
 if(a.owner!==session.owner)throw Error("Tài khoản không khớp.");
 authSave({...session,...a});
 return session.access;
}
async function rpc(name,body={}){
 let t=await token();
 try{return await request("/rest/v1/rpc/"+name,{body,token:t})}
 catch(e){if(e.status!==401)throw e;session.expires=0;t=await token();return request("/rest/v1/rpc/"+name,{body,token:t})}
}
function persist(next){
 // State and sync journal are committed locally together before any network write.
 localStorage.setItem(KEY,JSON.stringify(next));
 state=next;
}
function meta(){
 const m=state._cloud;
 if(m&&(m.owner!==session?.owner||m.project!==project))throw Error("Sổ này thuộc tài khoản đồng bộ khác. Đăng nhập đúng tài khoản để không trộn dữ liệu.");
 return m||{owner:session.owner,project,base:null,pending:null};
}
function saveMeta(m){persist({...state,_cloud:m})}
function withSnapshot(shared,m){
 const old=state,classes=[...shared.classes,...old.classes.filter(x=>x.id==="demo")];
 const ls={...shared.lessons};
 if(old.lessons.demo)ls.demo=old.lessons.demo;
 const current={};
 for(const c of classes){const a=ls[c.id]||[];if(a.length)current[c.id]=a.some(x=>x.id===old.current[c.id])?old.current[c.id]:a.at(-1).id}
 const active=classes.some(x=>x.id===old.activeClass)&&!(old.activeClass==="demo"&&shared.classes.length)?old.activeClass:classes[0]?.id||"";
 const changed=!C.equal(C.snapshot(old),shared);
 persist({...old,classes,lessons:ls,current,activeClass:active,target:shared.target,_cloud:m});
 if(changed){
  // Do not interrupt typing or the open lesson/class dialog.
  const el=document.activeElement;
  if(document.querySelector("#dialog")?.open||["INPUT","TEXTAREA","SELECT"].includes(el?.tagName)){
   const rerender=()=>{el?.removeEventListener("blur",rerender);if(!document.querySelector("#dialog")?.open)render()};
   el?.addEventListener("blur",rerender,{once:true});
   document.querySelector("#dialog")?.addEventListener("close",render,{once:true});
  }else render();
 }
}
async function settlePending(m){
 const p=m.pending,ack=await rpc("score_sync_commit",{expected_revision:p.revision,mutation_id:p.id,ciphertext:p.encrypted});
 if(!ack||typeof ack.ok!=="boolean")throw Error("Phản hồi đồng bộ không hợp lệ.");
 if(!ack.ok){saveMeta({...m,pending:null});return false}
 // Include taps that happened while the request was in flight; retries reuse the id.
 const local=C.snapshot(state),applied=C.merge(p.captured,local,p.merged);
 withSnapshot(applied,{...m,base:p.merged,pending:null,lastSync:Date.now()});
 return true;
}
async function cycle(){
 if(!configured||!session||busy||authBusy)return;
 if(!navigator.onLine){setStatus("Offline · điểm vẫn được lưu","pending");return}
 busy=true;setStatus("Đang đồng bộ…","pending");
 try{
  for(let i=0;i<6;i++){
   const m=meta();
   if(m.pending){await settlePending(m);continue}
   const row=await rpc("score_sync_read");
   if(!row||!Number.isSafeInteger(row.revision)||row.revision<0)throw Error("Máy chủ trả về phiên bản không hợp lệ.");
   const remote=row.encrypted?await C.decrypt(row.encrypted,session.key,session.owner):C.empty();
   const local=C.snapshot(state);
   const merged=C.merge(m.base,local,remote);
   if(C.equal(merged,remote)){
    withSnapshot(merged,{...m,base:remote,pending:null,lastSync:Date.now()});
    delay=0;setStatus("Đã đồng bộ · "+new Date().toLocaleTimeString("vi-VN",{hour:"2-digit",minute:"2-digit"}),"ok");return;
   }
   const encrypted=await C.encrypt(merged,session.key,session.owner);
   const pending={id:crypto.randomUUID(),revision:row.revision,encrypted,captured:local,merged};
   // If this fails (e.g. full storage), never transmit an unjournaled update.
   saveMeta({...m,pending});
   await settlePending(meta());
  }
  setStatus("Còn cập nhật đang chờ · sẽ thử lại","pending");delay=2500;
 }catch(e){
  delay=Math.min(Math.max(delay*2,5000),60000);
  const message=e?.name==="QuotaExceededError"?"Bộ nhớ thiết bị đầy · hãy sao lưu dữ liệu":e?.name==="AbortError"?"Kết nối chậm · sẽ thử lại":e.message||"Chưa đồng bộ được";
  setStatus(message+" · dữ liệu trên máy vẫn được giữ","pending");
 }finally{busy=false;schedule(delay||15000)}
}
function schedule(ms=1000){
 if(!session||!configured)return;
 clearTimeout(timer);
 timer=setTimeout(cycle,ms)
}
function notifySaved(){
 if(session){setStatus(navigator.onLine?"Đã lưu trên máy · chờ đồng bộ":"Offline · đã lưu trên máy","pending");schedule(900)}
}
function panel(){
 if(!configured)return '<section class="panel cloud-panel"><h3>Đồng bộ iPad & máy tính</h3><p data-sync-status>Chưa kết nối kho dữ liệu riêng.</p><p class="note">Chức năng chấm điểm offline vẫn hoạt động bình thường.</p></section>';
 if(session)return '<section class="panel cloud-panel"><h3>Đồng bộ iPad & máy tính</h3><p>Tài khoản: <strong>'+esc(session.email)+'</strong></p><p data-sync-status>'+esc(statusText())+'</p><p class="note">Điểm lưu ngay trên máy. Khi có mạng và app đang mở, dữ liệu mã hóa sẽ tự đồng bộ.</p><div class="row"><button class="btn primary" data-cloud-action="sync">Đồng bộ ngay</button><button class="btn ghost" data-cloud-action="logout">Ngắt đồng bộ</button></div></section>';
 return '<section class="panel cloud-panel"><h3>Đồng bộ iPad & máy tính</h3><p>Đăng nhập cùng tài khoản và dùng cùng mã bảo mật ở cả hai thiết bị. Danh sách và điểm được mã hóa trước khi tải lên kho dữ liệu riêng.</p><form id="cloudLogin" class="cloud-form"><div class="field"><label for="cloudEmail">Email</label><input id="cloudEmail" name="email" type="email" autocomplete="username" required></div><div class="field"><label for="cloudPassword">Mật khẩu sổ điểm</label><input id="cloudPassword" name="password" type="password" minlength="8" autocomplete="current-password" required></div><div class="field"><label for="cloudCode">Mã bảo mật riêng (ít nhất 12 ký tự)</label><input id="cloudCode" name="code" type="password" minlength="12" autocomplete="off" required></div><p class="note">Mã bảo mật khác mật khẩu, dùng để giải mã dữ liệu trên thiết bị mới. Lưu mã ở nơi an toàn; nếu quên, dữ liệu trên đám mây không thể giải mã.</p><p data-sync-status>'+esc(statusText())+'</p><div class="row"><button class="btn primary" type="submit" value="login">Đăng nhập</button><button class="btn ghost" type="submit" value="signup">Đăng ký lần đầu</button></div></form></section>';
}
document.addEventListener("submit",async e=>{
 if(e.target.id!=="cloudLogin")return;
 e.preventDefault();
 if(authBusy)return;
 if(!navigator.onLine){setStatus("Cần mạng cho lần đăng nhập đầu tiên","pending");return}
 const form=e.target,fd=new FormData(form),email=String(fd.get("email")).trim(),password=String(fd.get("password")),code=String(fd.get("code"));
 if(password===code){setStatus("Hãy chọn mã bảo mật khác mật khẩu.","pending");return}
 authBusy=true;
 for(const b of form.querySelectorAll("button"))b.disabled=true;
 setStatus("Đang kết nối…","pending");
 try{
  if(e.submitter?.value==="signup"){
   const data=await request("/auth/v1/signup?redirect_to="+encodeURIComponent("https://nthuonglann36-blip.github.io/so-diem-phat-bieu/"),{body:{email,password}});
   if(!data?.access_token){setStatus("Hãy mở email xác nhận tài khoản, rồi quay lại đăng nhập.","ok");return}
  }
  const a=readAuth(await request("/auth/v1/token?grant_type=password",{body:{email,password}}));
  if(state._cloud&&(state._cloud.owner!==a.owner||state._cloud.project!==project))throw Error("Sổ này đã liên kết với tài khoản khác. Vui lòng dùng đúng tài khoản cũ.");
  const key=await C.derive(code,project,a.owner);
  const row=await request("/rest/v1/rpc/score_sync_read",{body:{},token:a.access});
  if(!row||!Number.isSafeInteger(row.revision))throw Error("Kho dữ liệu chưa được thiết lập.");
  if(row.encrypted)await C.decrypt(row.encrypted,key,a.owner);
  // Validate the stored pending ciphertext as well, without sending it.
  if(state._cloud?.pending)await C.decrypt(state._cloud.pending.encrypted,key,a.owner);
  authSave({...a,key,project});
  // Bind to the correct account before any first upload.
  saveMeta(meta());
  lastStatus="Đăng nhập thành công";
  render();schedule(0);
 }catch(e){setStatus(e.message||"Không đăng nhập được","pending")}
 finally{authBusy=false;for(const b of form.querySelectorAll("button"))b.disabled=false;if(session)schedule(0)}
});
document.addEventListener("click",e=>{
 const action=e.target.closest("[data-cloud-action]")?.dataset.cloudAction;
 if(action==="sync"){schedule(0);return}
 if(action==="settings"){tab="settings";render();document.querySelector(".cloud-panel")?.scrollIntoView({block:"start"});return}
 if(action==="logout"){
  if(busy||authBusy){toast("Đợi đồng bộ hiện tại hoàn tất trước khi ngắt.");return}
  if(!confirm("Ngắt đồng bộ trên máy này? Danh sách và điểm vẫn được giữ trên máy."))return;
  clearTimeout(timer);authSave(null);lastStatus="";render();setStatus("Chưa đăng nhập đồng bộ");toast("Đã ngắt đồng bộ");
 }
});
window.addEventListener("online",()=>schedule(0));
window.addEventListener("offline",()=>setStatus("Offline · điểm vẫn được lưu","pending"));
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")schedule(0)});
window.addEventListener("focus",()=>schedule(0));
window.ScoreCloud={panel,notifySaved,statusText};
render();
setStatus(statusText(),session&&!navigator.onLine?"pending":"muted");
if(session)schedule(0);
})();
