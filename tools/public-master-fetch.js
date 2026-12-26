"use strict";
const {createHash}=require("node:crypto");
const {TextDecoder}=require("node:util");
const RAW_URL="https://raw.githubusercontent.com/TS15825868/xianjiawei/main/public-product-master.json";
const REST_URL="https://api.github.com/repos/TS15825868/xianjiawei/contents/public-product-master.json?ref=main";
const headers={"user-agent":"xianjiawei-lineoa-public-product-ssot","cache-control":"no-cache"};
const options=(accept)=>({headers:{...headers,accept},redirect:"error",signal:AbortSignal.timeout(10000)});

function decodeGitHubContent(entry){
  if(entry?.type!=="file"||entry.path!=="public-product-master.json"||entry.name!=="public-product-master.json"||entry.encoding!=="base64"||typeof entry.content!=="string"||typeof entry.sha!=="string"||! /^[a-f0-9]{40}$/.test(entry.sha)) throw new Error("GitHub contents source metadata invalid");
  const encoded=entry.content.replace(/[\r\n]/g,"");
  if(encoded.length>1400000||!encoded||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error("GitHub contents base64 invalid");
  const bytes=Buffer.from(encoded,"base64");
  if(bytes.toString("base64")!==encoded||!Number.isSafeInteger(entry.size)||entry.size!==bytes.length)throw new Error("GitHub contents size or base64 mismatch");
  const sha=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
  if(sha!==entry.sha)throw new Error("GitHub contents blob integrity mismatch");
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
}

async function fetchPublicMaster(url=RAW_URL,request=fetch){
  let response,rawError;
  try{
    response=await request(url,options("application/json"));
  }catch(error){rawError=error;}
  if(response?.ok)return response.json();
  if(!rawError)rawError=new Error("HTTP "+response?.status);
  // A healthy but malformed source is not a transport failure; its JSON/validation
  // must fail as before. No fallback for custom source or authoritative 4xx.
  if(url!==RAW_URL||(!response&&!rawError)|| (response&&response.status!==429&&response.status<500))throw rawError;
  try{
    const fallback=await request(REST_URL,options("application/vnd.github+json"));
    if(!fallback.ok)throw new Error("HTTP "+fallback.status);
    const master=decodeGitHubContent(await fallback.json());
    console.log("INFO: public product master fetched from official GitHub contents API (main, verified blob).");
    return master;
  }catch(error){throw new Error("無法下載官網公開產品母資料：raw "+rawError.message+"; GitHub contents "+error.message);}
}
module.exports={RAW_URL,REST_URL,fetchPublicMaster};
