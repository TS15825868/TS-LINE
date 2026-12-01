"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const source=fs.readFileSync(require("node:path").join(__dirname,"server.js"),"utf8");
const message=source.slice(source.indexOf("async function handleMessage(event)"),source.indexOf("function recordCustomerReplyTiming("));
assert.ok(message.length>1000);
assert.doesNotMatch(message,/您好，歡迎來到仙加味/);
assert.match(message,/if \(event\.message\.type !== "text"\) \{[\s\S]*?return true;/);
assert.match(message,/return true;\s*\}\s*$/);
assert.match(source,/event\.follow\?\.isUnblocked !== false \|\| friendState\.welcomeAttempted/);
assert.match(source,/friendState\.welcomeAttempted = true;\s*const claimed = !customerReceipts\.enabled\(\) \|\| await customerReceipts\.claim\("welcome", event\.source\.userId\);\s*result = !claimed \|\| await reply\(event\.replyToken, mascotWelcomeReply\(\)\)/);
assert.match(message,/text === "訂購與試喝"/);
console.log("PASS ordinary chat and attachments remain silent; follow welcome and explicit service routes preserved");

assert.match(message,/state\.lastHumanWaitAt<60\*60\*1000/);
assert.match(message,/customerReceipts\.claim\("human_wait", event\.source\.userId\)/);
assert.match(message,/將由專人接續回覆/);

assert.match(message,/Date\.now\(\)-state\.lastProductAt < 30\*60\*1000/);
assert.match(message,/mentions === 1 \? product\.id : null/);
assert.match(message,/!state\.businessInquiry && !state\.merchantOrderInquiry && !state\.merchantQuickOrder/);
