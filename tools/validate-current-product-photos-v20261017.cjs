"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const official=JSON.parse(fs.readFileSync("assets/data/official-products.json"));
const bot=JSON.parse(fs.readFileSync("data.json"));
const partner=JSON.parse(fs.readFileSync("partner-inquiry-catalog.json"));
const photo=JSON.parse(fs.readFileSync("line-product-photo-authority.json"));
const ids=["guilu-gao","guilu-drink-30","guilu-drink-180","luerong-fen"];
for(const id of ids){
 const a=official.products.find(x=>x.id===id),b=bot.products.find(x=>x.id===id);
 assert.ok(a&&b,"missing official "+id);
 assert.equal(a.approvedProductImage,b.image);
 assert.equal(b.image,b.imageUrl);
 assert.equal(b.image,b.image_url);
 assert.equal(a.approvedProductImage,photo.approvedCustomerMainImages[id]);
 if(id==="luerong-fen"){
  const verified="https://ts15825868.github.io/xianjiawei/images/catalog-clean-studio-v20261016-v5/luerong-fen-closed-detail.webp";
  assert.equal(b.image,verified);
  assert.equal(b.officialOriginalImage,verified);
  assert.equal(photo.products[id],verified);
  assert.equal(photo.luerongPhotoCorrectionReceipt.replacementSha256,"f507493dab13b6936d9de47f789d201033bf984747e9683de58bc68f9067d634");
 }else{
  assert.ok(photo.products[id]?.includes("/images/products-v3/"),"identity originals must not change");
  assert.ok(b.image.includes("/catalog-owner-final-v20261017/"),"no stale image "+id);
 }
}
for(const p of partner.products.filter(x=>x.approvedImage)){
 const main=new URL(p.approvedImage);
 assert.equal(main.origin,"https://ts15825868.github.io","Unexpected photo host "+p.id);
 assert.ok(main.pathname.startsWith("/xianjiawei/images/"),"Partner media must remain a verified website image "+p.id);
 assert.ok((main.pathname.includes("/catalog-owner-final-v20261017/") || (["royalherb-erzhenbao-64","uboss-sizhenbao"].includes(p.id) && main.pathname === `/xianjiawei/images/catalog-real-owner-v20261019/${p.id}-front.png`) || (["baumann-ginseng-loquat","sun-e-ginseng-citrus"].includes(p.id) && main.pathname === `/xianjiawei/images/partner-products/20261113/${p.id}-main.webp`)),"Unverified original carton source "+p.id);
 assert.ok((p.approvedDetailImages||[]).every(url=>{
   const detail=new URL(url);
   return detail.origin===main.origin && detail.pathname.startsWith("/xianjiawei/images/");
 }),"Unverified partner detail photo host "+p.id);
}
console.log("PASS LINE own products and "+partner.products.filter(p=>p.approvedImage).length+" public partner/variant photos; authenticity, host and detail media checked");
