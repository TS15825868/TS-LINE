'use strict';

// Run in a separate process from a checkout with the official ERP repository next to it.
// Both listeners bind to loopback. No credentials, outbound LINE messages, or live DB.

const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const http = require('node:http');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {setTimeout:sleep} = require('node:timers/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const dir = __dirname;
const erp = path.resolve(dir, '..', 'erp', 'edge');
for (const name of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'TMPDIR', 'NODE_ENV'].includes(name)) delete process.env[name];
}
const channelSecret='local-fixture-channel-secret';
const intakeSecret='local-fixture-intake-secret-at-least-32-characters';
Object.assign(process.env,{CHANNEL_SECRET:channelSecret,CHANNEL_ACCESS_TOKEN:'local-fixture-not-a-real-token',XJW_B2B_PERSIST_ENABLED:'true',XJW_B2B_INTAKE_SECRET:intakeSecret,OWNER_LINE_USER_ID:'U'+'9'.repeat(32)});
const nativeFetch=global.fetch;
const sdk=require("node:module").createRequire(dir+"/server.js")("@line/bot-sdk");
const replies=new Map(), notices=[];
sdk.messagingApi.MessagingApiClient.prototype.replyMessage=async function(q){assert.ok(!replies.has(q.replyToken));replies.set(q.replyToken,q.messages);return{};};
sdk.messagingApi.MessagingApiClient.prototype.pushMessage=async function(q){assert.equal(q.to,process.env.OWNER_LINE_USER_ID);notices.push(q.messages);return{};};
let seq=0, lineSrv, erpSrv, sqlite;
function waitReply(key){return (async()=>{for(let i=0;i<200;i++){if(replies.has(key))return replies.get(key);await sleep(25)}throw Error('missing reply '+key)})()}
async function init(){
 const [{businessInquirySchema},{businessInquiryCrmSchema},{businessInquiryIntake},{businessInquiryManagement}]=await Promise.all(['business-inquiries.mjs','business-inquiry-crm.mjs','business-inquiry-intake.mjs','business-inquiry-management.mjs'].map(p=>import(pathToFileURL(path.join(erp,p)).href)));
 sqlite=new DatabaseSync(':memory:');sqlite.exec(businessInquirySchema+'\n'+businessInquiryCrmSchema);
 const db={prepare:q=>({bind:(...a)=>({first:async()=>sqlite.prepare(q).get(...a),run:async()=>sqlite.prepare(q).run(...a),all:async()=>({results:sqlite.prepare(q).all(...a)})})})};
 const env={DB:db,XJW_B2B_INTAKE_ENABLED:'true',XJW_B2B_INTAKE_SECRET:intakeSecret};
 erpSrv=http.createServer(async(q,r)=>{
  try{
   let chunks=[];for await(const c of q)chunks.push(c);
   const u='http://127.0.0.1'+q.url;
   const req=new Request(u,{method:q.method,headers:q.headers,...(q.method==='POST'?{body:Buffer.concat(chunks)}:{})});
   const res=q.method==='POST'?await businessInquiryIntake(req,env):await businessInquiryManagement(req,env,async()=>({role:'sales'}));
   r.writeHead(res.status,Object.fromEntries(res.headers));r.end(Buffer.from(await res.arrayBuffer()));
  }catch(e){r.writeHead(500);r.end();console.error('isolated ERP error',e.message)}
 }).listen(0,'127.0.0.1');await once(erpSrv,'listening');
 const erpBase='http://127.0.0.1:'+erpSrv.address().port;
 global.fetch=(input,init)=>{
   const u=new URL(typeof input==='string'||input instanceof URL?input:input.url);
   if(u.origin==='https://xianjiawei-internal.tung314069.workers.dev'&&u.pathname==='/api/internal/business-inquiries')return nativeFetch(erpBase+u.pathname,init);
   return Promise.resolve(new Response('{}',{status:503}));
 };
 const {app}=require(path.join(dir,'server.js'));lineSrv=app.listen(0,'127.0.0.1');await once(lineSrv,'listening');
 const lineBase='http://127.0.0.1:'+lineSrv.address().port;
 async function send(event){const body=JSON.stringify({destination:'U'+'d'.repeat(32),events:[event]});const signature=createHmac('sha256',channelSecret).update(body).digest('base64');const response=await nativeFetch(lineBase+'/webhook',{method:'POST',headers:{'content-type':'application/json','x-line-signature':signature},body});assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true})}
 async function type(who,text){const n=++seq;let e={type:'message',mode:'active',replyToken:'fixture-'+n,webhookEventId:'fixture-event-'+n,timestamp:Date.now(),deliveryContext:{isRedelivery:false},source:{type:'user',userId:who},message:{type:'text',id:String(n),text}};await send(e);return {e,m:await waitReply(e.replyToken)}}
 for (const [label,steps] of [['商家合作',['商家合作','合作類型｜批發採購','測試商家／以 LINE 聯絡','合作需求｜索取報價']],['批發詢價',['商家下單','測試商家／以 LINE 聯絡','測試商品 3 罐','待討論']]]){
  const who='U'+(label==='商家合作'?'1':'2').repeat(32);
  let m;
  for(const [index,step] of steps.entries()){
   ({m}=await type(who,step));
   if(label==='商家合作'&&(index===0||index===2)){
    assert.deepEqual(m.map(card=>card.contents.footer.contents.length),index===0?[3,3,2]:[3,3,1]);
    assert.ok(m.every(card=>card.type==='flex'&&card.contents.body.backgroundColor==='#F7F4ED'));
    const actions=m.flatMap(card=>card.contents.footer.contents.map(button=>button.action.text));
    assert.ok(actions.includes(steps[index+1]));
    assert.equal(actions.at(-1),'取消合作洽談');
    assert.ok(actions.every(action=>m[0].altText.includes(action)));
   }
  }
  const act=m[0]?.contents?.footer?.contents?.[0]?.action?.text,id=act?.split('｜').at(-1);
  assert.match(id??'',/^B2B-/);
  const url=erpBase+'/api/business-inquiries?q='+encodeURIComponent(id);
  assert.equal((await (await nativeFetch(url)).json()).inquiries.length,0);
  const first=await type(who,act);assert.match(first.m[0].text,new RegExp(id));
  const size=replies.size, alerts=notices.length;await send({...first.e,deliveryContext:{isRedelivery:true}});await sleep(100);
  assert.equal(replies.size,size);assert.equal(notices.length,alerts);
  const repeat=await type(who,act);assert.match(repeat.m[0].text,new RegExp(id));assert.equal(notices.length,alerts);
  const response=await nativeFetch(url);assert.equal(response.status,200);const rows=(await response.json()).inquiries;
  assert.equal(rows.length,1);assert.equal(rows[0].id,id);assert.equal(rows[0].source,'LINE');assert.equal(rows[0].notification_status,'sent');
  console.log(label+': HTTP LINE acknowledgement / same ERP receipt / 1 row / no repeat alerts');
 }
 assert.equal(notices.length,2);
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM business_inquiry_crm_delivery').get().n,0);
 console.log('2 test inquiries, 2 mock owner alerts, 0 external messages or CRM entries');
}
init().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{lineSrv?.closeAllConnections();erpSrv?.closeAllConnections();lineSrv?.close();erpSrv?.close();sqlite?.close();});
