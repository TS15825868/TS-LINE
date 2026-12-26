"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const {createCustomerReplyObservation}=require("./line-customer-reply-observation");
const source=fs.readFileSync(require("node:path").join(__dirname,"server.js"),"utf8");

const fixture=(clock=()=>Date.now())=>{
 const observation=createCustomerReplyObservation(clock);
 const harness=vm.runInNewContext(["(function(client){",
 'let lastReplySuccessAt="",lastReplyError="";',
 'const fallbackReplyText=()=>"offline";const mainQuick=()=>[];',
 source.slice(source.indexOf("function canUseTextFallback(error)"),source.indexOf("function productBubble(product)")),
 "return reply;})"].join("\n"),{Date,replyObservation:observation,console:{warn(){},error(){}}});
 return {observation,harness};
};
test("SDK ACK timestamp is from reply boundary, not slow handler completion",async()=>{
 let clock=Date.parse("2026-12-26T13:00:00Z");const {observation,harness}=fixture(()=>clock);
 const event={type:"message",timestamp:clock-500};
 assert.equal(observation.snapshot().lastCustomerReplyDisposition,"no_evidence");
 await observation.observe(event,async()=>{
  assert.equal(await harness({replyMessage:async()=>{clock+=100}})("OFFLINE_TOKEN",{type:"text",text:"OFFLINE"}),true);
  clock+=900;
 });
 assert.deepEqual(observation.snapshot(),{
 lastCustomerReplyDisposition:"acknowledged",lastCustomerReplyDispositionAt:new Date(clock).toISOString(),
 lastCustomerReplyAcknowledgedAt:new Date(clock-900).toISOString(),lastCustomerReplyAckApproxMs:600,
 lastCustomerReplyFailureAt:"",lastCustomerReplySuccessAt:new Date(clock-900).toISOString(),lastCustomerReplyFailureUnresolved:false});
});
test("silent, uncertain SDK failure, missing credentials, handler failure and unsupported event distinguish evidence",async()=>{
 const {observation,harness}=fixture();const event={type:"message",timestamp:Date.now()};
 await observation.observe(event,async()=>true);assert.equal(observation.snapshot().lastCustomerReplyDisposition,"silent");
 assert.equal(observation.snapshot().lastCustomerReplyAcknowledgedAt,"");assert.equal(observation.snapshot().lastCustomerReplyAckApproxMs,null);
 await observation.observe(event,async()=>harness({replyMessage:async()=>{throw {status:503}}})("OFFLINE",{type:"text"}));
 assert.equal(observation.snapshot().lastCustomerReplyDisposition,"failed");
 await observation.observe(event,()=>harness(null)("OFFLINE",{type:"text"}));assert.equal(observation.snapshot().lastCustomerReplyDisposition,"failed");
 await assert.rejects(observation.observe(event,()=>{throw Error("offline");}));assert.equal(observation.snapshot().lastCustomerReplyDisposition,"failed");
 const latest=observation.snapshot();await observation.observe({type:"unfollow"},async()=>true);assert.deepEqual(observation.snapshot(),latest);
});
test("safe fallback resolves, but uncertain failure never invents acceptance",async()=>{
 const {observation,harness}=fixture();let count=0;
 await observation.observe({type:"follow",timestamp:-1},()=>harness({replyMessage:async()=>{
   count++;if(count===1)throw {status:400,body:{message:"Invalid messages[0].contents"}};
 }})("OFFLINE",{type:"flex"}));assert.equal(count,2);assert.equal(observation.snapshot().lastCustomerReplyDisposition,"acknowledged");
 assert.equal(observation.snapshot().lastCustomerReplyAckApproxMs,null);
});
test("concurrent silent/ack/failed event isolation, completion order, no private metadata",async()=>{
 const {observation,harness}=fixture();let release;
 const slow=observation.observe({type:"message",timestamp:Date.now(),source:{userId:"PRIVATE_TEST"}},()=>harness({replyMessage:()=>new Promise(r=>{release=r})})("TOKEN_TEST",{type:"text",text:"MESSAGE_TEST"}));
 await observation.observe({type:"message"},async()=>true);
 assert.equal(observation.snapshot().lastCustomerReplyDisposition,"silent");
 release();await slow;
 assert.equal(observation.snapshot().lastCustomerReplyDisposition,"acknowledged");
 await observation.observe({type:"message"},async()=>false);
 assert.equal(observation.snapshot().lastCustomerReplyDisposition,"failed");
 const raw=JSON.stringify(observation.snapshot());assert.doesNotMatch(raw,/PRIVATE_TEST|TOKEN_TEST|MESSAGE_TEST/);
});
test("actual SDK failure remains unresolved across silent events; only actual ACK clears it, including same-ms ordering",async()=>{
 const now=Date.parse("2026-12-26T13:00:00Z");
 const {observation,harness}=fixture(()=>now),event={type:"message",timestamp:now};
 await observation.observe(event,()=>harness({replyMessage:async()=>{throw {status:503}}})("OFFLINE1",{type:"text"}));
 const failedAt=observation.snapshot().lastCustomerReplyFailureAt;
 assert.equal(failedAt,new Date(now).toISOString());assert.equal(observation.snapshot().lastCustomerReplyFailureUnresolved,true);
 await observation.observe(event,async()=>true);
 assert.equal(observation.snapshot().lastCustomerReplyDisposition,"silent");assert.equal(observation.snapshot().lastCustomerReplyFailureAt,failedAt);assert.equal(observation.snapshot().lastCustomerReplyFailureUnresolved,true);
 await observation.observe(event,()=>harness({replyMessage:async()=>{}})("OFFLINE2",{type:"text"}));
 assert.equal(observation.snapshot().lastCustomerReplySuccessAt,failedAt);assert.equal(observation.snapshot().lastCustomerReplyFailureUnresolved,false);
 await observation.observe(event,()=>harness({replyMessage:async()=>{throw {status:503}}})("OFFLINE3",{type:"text"}));
 assert.equal(observation.snapshot().lastCustomerReplyFailureUnresolved,true);
});
assert.match(source,/return replyObservation\.observe\(event,async\(\)=>\{/);
assert.match(source,/\.\.\.replyObservation\.snapshot\(\)/);
assert.match(source,/customerReplyFullyDeliveredVerified:false/);
