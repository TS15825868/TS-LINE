"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { path, readSupportStats } = require("./line-support-stats");

const names = ["LINE_SUPPORT_BRIDGE_SECRET","SUPABASE_URL","SUPABASE_SECRET_KEY","SUPABASE_SERVICE_ROLE_KEY"];
const fixture = "unit-test-only-hmac-not-a-real-credential";
function setup(t) {
  const before = Object.fromEntries(names.map(n => [n,process.env[n]]));
  t.after(() => { for (const n of names) {
    if (before[n] === undefined) delete process.env[n]; else process.env[n] = before[n];
  }});
  process.env.LINE_SUPPORT_BRIDGE_SECRET=fixture;
  process.env.SUPABASE_URL="https://testproject.supabase.co";
  process.env.SUPABASE_SECRET_KEY="sb_secret_synthetic_test_only";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
}
function request(overrides={}) {
  const timestamp=String(Math.floor(Date.now()/1000));
  const nonce="12345678-1234-4234-8234-123456789abc";
  const headers={"x-xjw-timestamp":timestamp,"x-xjw-nonce":nonce,
    "x-xjw-signature":createHmac("sha256",fixture).update(["v1","GET",path,timestamp,nonce].join("\n")).digest("hex"),...overrides};
  return {originalUrl:path,get:n=>headers[n]};
}
function response() {
  return {status:200,headers:{},set(k,v){this.headers[k]=v;return this;},sendStatus(n){this.status=n;return this;},json(body){this.body=body;return this;}};
}
const noFetch=async()=>{assert.fail("unauthorized or unconfigured request reached database")};

test("missing secret, invalid signature, stale timestamp, malformed nonce and query rejected before I/O",async t=>{
  setup(t);
  for(const [req,status] of [[request({"x-xjw-signature":"0".repeat(64)}),401],[request({"x-xjw-timestamp":"1000000000"}),401],[request({"x-xjw-nonce":"invalid"}),401],[{...request(),originalUrl:path+"?extra=1"},401]]){
    const res=response();await readSupportStats(req,res,noFetch);assert.equal(res.status,status);assert.equal(res.headers["Cache-Control"],"no-store");
  }
  delete process.env.LINE_SUPPORT_BRIDGE_SECRET;
  const res=response();await readSupportStats(request(),res,noFetch);assert.equal(res.status,503);
});
test("valid signature claims nonce before reading aggregate-only fields",async t=>{
  setup(t);
  const calls=[];const fetcher=async(url,opts)=>{
    calls.push({url,opts});
    return calls.length===1?{ok:true,json:async()=>true}:{ok:true,json:async()=>[{category:"shipping",occurrences:3,last_seen:"2026-12-01T00:00:00Z",review_state:"pending",customer_text:"must not leak",user_id:"must not leak"}]};
  };
  const res=response();await readSupportStats(request(),res,fetcher);
  assert.equal(res.status,200);assert.equal(calls.length,2);
  assert.equal(calls[0].url.pathname,"/rest/v1/rpc/claim_line_support_read_nonce");assert.equal(calls[0].opts.method,"POST");
  assert.equal(calls[1].url.searchParams.get("select"),"category,occurrences,last_seen,review_state");
  assert.equal(calls[1].url.searchParams.get("limit"),"100");
  assert.ok(calls.every(x=>x.opts.redirect==="error"));
  assert.deepEqual(res.body,{topics:[{category:"shipping",occurrences:3,last_seen:"2026-12-01T00:00:00Z",review_state:"pending"}]});
});
test("replay and nonce storage failure never read topics",async t=>{
  setup(t);
  for(const [result,status] of [[{ok:true,json:async()=>false},409],[{ok:false},503]]){
    let n=0;const res=response();await readSupportStats(request(),res,async()=>{n++;return result;});assert.equal(n,1);assert.equal(res.status,status);
  }
});
test("unapproved database origin rejected, malformed upstream rows fail closed",async t=>{
  setup(t);
  process.env.SUPABASE_URL="https://example.invalid";
  let res=response();await readSupportStats(request(),res,noFetch);assert.equal(res.status,503);
  process.env.SUPABASE_URL="https://testproject.supabase.co";
  let n=0;res=response();await readSupportStats(request(),res,async()=>({ok:true,json:async()=>++n===1?true:{unexpected:true}}));assert.equal(res.status,503);
});
