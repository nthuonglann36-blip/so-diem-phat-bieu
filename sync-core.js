/* Offline-first private synchronization: data-only helpers; no network or roster. */
(function(root){
"use strict";
const empty=()=>({classes:[],lessons:{},target:10});
const clone=x=>JSON.parse(JSON.stringify(x));
const count=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const str=x=>typeof x==="string"?x:"";
const safeId=x=>typeof x==="string"&&x.length>0&&x.length<=200&&!["__proto__","constructor","prototype"].includes(x);
const cleanId=x=>{if(!safeId(x))throw Error("Mã dữ liệu không hợp lệ");return x};
const unique=(a)=>{const m=new Map();for(const x of a)m.set(x.id,x);return [...m.values()]};
function snapshot(s){
  const classes=unique((s.classes||[]).filter(c=>c.id!=="demo").map(c=>({id:cleanId(c.id),name:str(c.name),students:unique((c.students||[]).map(x=>({id:cleanId(x.id),name:str(x.name)})))})));
  const lessons=Object.fromEntries(classes.map(c=>{
    const ids=new Set(c.students.map(s=>s.id));
    const ls=unique((s.lessons?.[c.id]||[]).map(l=>({id:cleanId(l.id),name:str(l.name),date:str(l.date),closed:!!l.closed,scores:Object.fromEntries(Object.entries(l.scores||{}).filter(([id,n])=>ids.has(id)&&count(n)>0).sort(([a],[b])=>a.localeCompare(b)))})));
    return [c.id,ls]
  }));
  return {classes,lessons,target:Number.isFinite(s.target)&&s.target>0?s.target:10};
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function pick(b,l,r,initial){
  if(l===undefined)return r;
  if(r===undefined)return l;
  if(l===r)return l;
  if(initial)return r;
  if(l===b)return r;
  if(r===b)return l;
  return l;
}
function byId(a){return new Map((a||[]).map(x=>[x.id,x]))}
function union(base,local,remote,combine){
  const b=byId(base),l=byId(local),r=byId(remote);
  const ids=[...new Set([...r.keys(),...l.keys(),...b.keys()])];
  return ids.map(id=>combine(b.get(id),l.get(id),r.get(id))).filter(Boolean);
}
function merge(base,local,remote){
  const initial=!base,b=base||empty(),l=local,r=remote;
  const classes=union(b.classes,l.classes,r.classes,(bc,lc,rc)=>{
    const c=lc||rc||bc;if(!c)return null;
    return {id:c.id,name:pick(bc?.name,lc?.name,rc?.name,initial),students:union(bc?.students,lc?.students,rc?.students,(bs,ls,rs)=>{const x=ls||rs||bs;return {id:x.id,name:pick(bs?.name,ls?.name,rs?.name,initial)}})};
  });
  const lessons=Object.fromEntries(classes.map(c=>{
    const ls=union(b.lessons[c.id],l.lessons[c.id],r.lessons[c.id],(bl,ll,rl)=>{
      const x=ll||rl||bl;
      const scores={};
      for(const s of c.students){
        const bv=count(bl?.scores[s.id]),lv=ll?count(ll.scores[s.id]):bv,rv=rl?count(rl.scores[s.id]):bv;
        let n;
        if(!bl) n=ll&&rl?Math.max(lv,rv):ll?lv:rl?rv:bv; // initial independent imports: never double the same lesson
        else n=Math.max(0,lv+rv-bv); // add independent edits since last shared version
        if(n>0)scores[s.id]=n;
      }
      return {id:x.id,name:pick(bl?.name,ll?.name,rl?.name,initial),date:pick(bl?.date,ll?.date,rl?.date,initial),closed:!!pick(bl?.closed,ll?.closed,rl?.closed,initial),scores};
    });
    return [c.id,ls];
  }));
  return snapshot({classes,lessons,target:initial?(l.target!==10&&r.target===10?l.target:r.target):pick(b.target,l.target,r.target,false)});
}
const to64=bytes=>{let chunks=[];for(let i=0;i<bytes.length;i+=8192)chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));return btoa(chunks.join(""))};
const from64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
async function derive(code,project,owner){
 const seed=await crypto.subtle.importKey("raw",encoder.encode(code.normalize("NFC")),"PBKDF2",false,["deriveBits"]);
 const salt=encoder.encode("so-diem-phat-bieu/1/"+project+"/"+owner);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:310000,hash:"SHA-256"},seed,256);
 return to64(new Uint8Array(bits));
}
async function getKey(key){return crypto.subtle.importKey("raw",from64(key),"AES-GCM",false,["encrypt","decrypt"])}
const aad=owner=>encoder.encode("so-diem-phat-bieu/1/"+owner);
async function encrypt(data,key,owner){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const bytes=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(owner)},await getKey(key),encoder.encode(JSON.stringify(data)));
 return {v:1,iv:to64(iv),data:to64(new Uint8Array(bytes))};
}
async function decrypt(blob,key,owner){
 if(!blob||blob.v!==1||typeof blob.iv!=="string"||typeof blob.data!=="string")throw Error("Bản đồng bộ không hợp lệ");
 try{
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(blob.iv),additionalData:aad(owner)},await getKey(key),from64(blob.data));
  const parsed=JSON.parse(decoder.decode(bytes));
  if(!Array.isArray(parsed.classes)||!parsed.lessons)throw Error("Dữ liệu không hợp lệ");
  return snapshot(parsed);
 }catch(e){throw Error("Mã bảo mật không khớp hoặc dữ liệu chung không hợp lệ. Không ghi đè dữ liệu.")}
}
const core={empty,clone,snapshot,equal,merge,derive,encrypt,decrypt};
if(typeof module!=="undefined"&&module.exports)module.exports=core;else root.ScoreSyncCore=core;
})(typeof globalThis!=="undefined"?globalThis:this);
