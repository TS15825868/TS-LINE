"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const data=require("./data.json");
const mod={exports:{}};
vm.runInNewContext(fs.readFileSync(require("node:path").join(__dirname,"line-card-compact-guard.js"),"utf8"),{module:mod,require:()=>({})});
const guard=mod.exports;
const fixture=(title,description)=>({type:"bubble",hero:{type:"image",url:"https://example.invalid/image.jpg",aspectMode:"fit",aspectRatio:"1:1"},body:{type:"box",contents:[{type:"text",text:title,weight:"bold"},{type:"text",text:description,maxLines:4}]},footer:{type:"box",contents:[{type:"button",action:{type:"message",text:"我要人工客服",label:"人工客服"}}]}});
test("current recommendation retains authoritative text without retired products",()=>{
 const copy="先依固定日常安排、方便即飲或自行搭配飲品來比較。產品規格與價格仍以正式產品卡為準。";
 const b=fixture("依日常使用方式幫你選",copy);
 guard.compactBubble(b);
 assert.equal(b.body.contents[1].text,copy);
 assert.doesNotMatch(b.body.contents[1].text,/湯塊|龜鹿膠/);
 assert.equal(b.body.contents[1].maxLines,undefined);
});
test("all current usage details and action buttons survive mobile formatting",()=>{
 for(const p of data.products){
  const text=p.usage.join("\n\n");
  const b=fixture(p.displayName+"｜使用方式",text);
  const footer=JSON.stringify(b.footer.contents);
  guard.compactBubble(b);
  for(const line of p.usage)assert.ok(b.body.contents[1].text.includes(line),p.id+": "+line);
  assert.equal(b.body.contents[1].maxLines,undefined);
  assert.equal(JSON.stringify(b.footer.contents),footer);
 }
});
test("medical referral note and new authoritative recommendation survive",()=>{
 const copy="鹿茸粉可依飲食習慣搭配。個人體質、疾病與用藥問題會轉介中醫師協助判斷。";
 const b=fixture("自行搭配飲品",copy);
 guard.compactBubble(b);
 assert.equal(b.body.contents[1].text,copy);
});
test("non-guide card mentioning usage or recommendation is not rewritten",()=>{
 for(const [title,copy] of [["選購服務","請選擇產品使用方式或幫我推薦"],["二珍寶精華膏湯塊","正式商品使用方式請洽客服"]]){
  const b=fixture(title,copy);const before=JSON.stringify(b);guard.compactBubble(b);assert.equal(JSON.stringify(b),before);
 }
});
