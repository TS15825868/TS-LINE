"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {RAW_URL,REST_URL,fetchPublicMaster}=require("./public-master-fetch");
const master={authority:"user-confirmed-current",products:[{id:"測試"}]};
const entry=(value=master)=>{
 const bytes=Buffer.from(JSON.stringify(value));
 return {type:"file",name:"public-product-master.json",path:"public-product-master.json",encoding:"base64",content:bytes.toString("base64").replace(/(.{20})/g,"$1\n"),size:bytes.length,sha:createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex")};
};
const result=(status,body)=>({status,ok:status>=200&&status<300,json:async()=>body});
const mock=(...results)=>{const calls=[];return {calls,request:async(url,options)=>{calls.push(url);assert.equal(options.redirect,"error");assert.ok(options.signal instanceof AbortSignal);const item=results.shift();if(item instanceof Error)throw item;return item;}};};
test("raw success prevents extra request",async()=>{const m=mock(result(200,master));assert.deepEqual(await fetchPublicMaster(RAW_URL,m.request),master);assert.deepEqual(m.calls,[RAW_URL]);});
test("raw 503 and transport error each use exact same current GitHub source",async()=>{for(const primary of [result(503),new Error("timeout"),result(429)]){const m=mock(primary,result(200,entry()));assert.deepEqual(await fetchPublicMaster(RAW_URL,m.request),master);assert.deepEqual(m.calls,[RAW_URL,REST_URL]);}});
test("both providers fail closed",async()=>{const m=mock(result(503),result(503));await assert.rejects(fetchPublicMaster(RAW_URL,m.request),/raw HTTP 503; GitHub contents HTTP 503/);assert.deepEqual(m.calls,[RAW_URL,REST_URL]);});
test("wrong path, malformed base64, incorrect size, invalid SHA, noncanonical data or invalid JSON fail closed",async()=>{for(const invalid of [{...entry(),path:"other.json"},{...entry(),content:"invalid!!!"},{...entry(),size:1},{...entry(),sha:"0".repeat(40)},{...entry(),encoding:"utf-8"},{...entry(),content:"AB=="},(()=>{const bytes=Buffer.from("{");return {...entry(),size:bytes.length,content:bytes.toString("base64"),sha:createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex")}})()]){const m=mock(result(503),result(200,invalid));await assert.rejects(fetchPublicMaster(RAW_URL,m.request),/GitHub contents/);assert.equal(m.calls.length,2);}});
test("404, custom source, and healthy invalid JSON do not silently fall back",async()=>{for(const [url,primary] of [[RAW_URL,result(404)],["https://example.invalid/master",result(503)],[RAW_URL,{ok:true,status:200,json:async()=>{throw new Error("invalid JSON")}}]]){const m=mock(primary);await assert.rejects(fetchPublicMaster(url,m.request));assert.deepEqual(m.calls,[url]);}});
