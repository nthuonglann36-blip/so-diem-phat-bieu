const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict"),crypto=require("node:crypto").webcrypto;
globalThis.crypto=crypto;
const C=require("./sync-core.js");
const script=fs.readFileSync(__dirname+"/sync-client.js","utf8").replace("window.ScoreCloud={panel,notifySaved,statusText}","window.ScoreCloud={panel,notifySaved,statusText,cycle}");
const project="https://test.supabase.co",owner="owner-1";
const cloud={revision:0,encrypted:null,receipts:new Map(),failNextAfterCommit:false};
const initial=()=>({version:1,classes:[],lessons:{},current:{},activeClass:"",target:10});
const sample=()=>({...initial(),classes:[{id:"10A",name:"10A",students:[{id:"1",name:"Học sinh mẫu"}]}],lessons:{"10A":[{id:"l1",name:"Lesson 1",date:"2026-12-28",closed:false,scores:{"1":2}}]},activeClass:"10A",current:{"10A":"l1"}});
async function device(key,local,oldStore){
 const store=oldStore||new Map();
 if(!oldStore){
  store.set("participation-cloud-session-v1",JSON.stringify({project,key,owner,access:"token",refresh:"refresh",expires:Date.now()+3600000,email:"test@example.invalid"}));
  store.set("data",JSON.stringify(local));
 }
 const fakeFetch=async (url,opt)=>{
  const path=new URL(url).pathname;
  const reply=x=>({ok:true,status:200,json:async()=>x});
  if(path.endsWith("score_sync_read"))return reply({revision:cloud.revision,encrypted:cloud.encrypted});
  if(path.endsWith("score_sync_commit")){
   const {mutation_id:id,expected_revision:rev,ciphertext}=JSON.parse(opt.body);
   if(cloud.receipts.has(id))return reply({ok:true,revision:cloud.receipts.get(id),replayed:true});
   if(rev!==cloud.revision)return reply({ok:false,revision:cloud.revision});
   cloud.encrypted=ciphertext;cloud.revision++;cloud.receipts.set(id,cloud.revision);
   if(cloud.failNextAfterCommit){cloud.failNextAfterCommit=false;throw Error("Network lost after commit")}
   return reply({ok:true,revision:cloud.revision});
  }
  throw Error("Unexpected request");
 };
 const doc={querySelectorAll:()=>[],querySelector:()=>null,addEventListener(){},activeElement:null};
 const ctx={ScoreSyncCore:C,SCORE_SYNC_CONFIG:{url:project,publishableKey:"sb_publishable_test"},document:doc,navigator:{onLine:true},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},state:JSON.parse(store.get("data")),KEY:"data",render(){},toast(){},esc:x=>x,fetch:fakeFetch,AbortController,crypto,TextEncoder,TextDecoder,Date,URL,atob,btoa,setTimeout:()=>1,clearTimeout(){},addEventListener(){}};
 ctx.window=ctx;
 vm.createContext(ctx);vm.runInContext(script,ctx);
 return {ctx,store,sync:()=>ctx.ScoreCloud.cycle(),point:()=>ctx.state.lessons["10A"]?.[0]?.scores["1"]||0,add:n=>{ctx.state.lessons["10A"][0].scores["1"]=(ctx.state.lessons["10A"][0].scores["1"]||0)+n;store.set("data",JSON.stringify(ctx.state));ctx.ScoreCloud.notifySaved()},online:v=>ctx.navigator.onLine=v};
}
(async()=>{
 const key=await C.derive("mã bảo mật thử nghiệm",project,owner);
 let a=await device(key,sample());let b=await device(key,initial());
 await a.sync();assert.equal(cloud.revision,1);await b.sync();assert.equal(b.point(),2);
 a.online(false);a.add(1);await a.sync();assert.equal(a.point(),3);
 b.add(2);await b.sync();assert.equal(b.point(),4);
 a.online(true);await a.sync();await b.sync();assert.equal(a.point(),5);assert.equal(b.point(),5);
 // Acknowledgement lost after a successful commit; restart and retry without adding twice.
 a.add(1);cloud.failNextAfterCommit=true;await a.sync();assert(a.ctx.state._cloud.pending);const rev=cloud.revision;
 a=await device(key,null,a.store);await a.sync();assert.equal(a.point(),6);assert.equal(cloud.revision,rev);await b.sync();assert.equal(b.point(),6);
 // A wrong key must never overwrite the shared encrypted record.
 const wrong=await C.derive("mã bí mật khác hẳn",project,owner);const x=await device(wrong,initial());let old=cloud.revision;await x.sync();assert.equal(cloud.revision,old);assert.equal(x.ctx.state.classes.length,0);
 console.log("Mock two-device integration passed: initial roster, offline, concurrent edits, restart after lost acknowledgement, wrong key");
})().catch(e=>{console.error(e);process.exit(1)});
