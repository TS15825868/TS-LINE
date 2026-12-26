"use strict";
const {AsyncLocalStorage}=require("node:async_hooks");

// A per-event context (not token keyed) protects overlapping handlers from
// borrowing another event's provider acknowledgment. Never store customer IDs,
// tokens, messages, or SDK errors. These process-local fields are evidence of
// API acceptance only; they are not a recipient delivery receipt.
function createCustomerReplyObservation(now=Date.now){
  const context=new AsyncLocalStorage();
  let latest={
    lastCustomerReplyDisposition:"no_evidence",
    lastCustomerReplyDispositionAt:"",
    lastCustomerReplyAcknowledgedAt:"",
    lastCustomerReplyAckApproxMs:null
  };
  let lastCustomerReplyFailureAt="",lastCustomerReplySuccessAt="",lastCustomerReplyFailureUnresolved=false;
  function attempt(){
    const state=context.getStore();
    if(state)state.attempted=true;
  }
  function acknowledge(){
    const state=context.getStore();
    if(state&&state.attempted){
      state.ackAt=now();
      lastCustomerReplySuccessAt=new Date(state.ackAt).toISOString();
      lastCustomerReplyFailureUnresolved=false;
    }
  }
  function failProvider(){
    const state=context.getStore();
    if(state&&state.attempted){
      lastCustomerReplyFailureAt=new Date(now()).toISOString();
      lastCustomerReplyFailureUnresolved=true;
    }
  }
  async function observe(event,handle){
    if(!["follow","postback","message"].includes(event?.type))return handle();
    const eventAt=Number(event?.timestamp);
    return context.run({attempted:false,ackAt:null},async()=>{
      let success=false;
      try{
        const result=await handle();
        success=result!==false;
        return result;
      }finally{
        const end=now(),state=context.getStore(),ack=state.ackAt;
        const acknowledged=ack!==null;
        latest={
          lastCustomerReplyDisposition:acknowledged?"acknowledged":success&&!state.attempted?"silent":"failed",
          lastCustomerReplyDispositionAt:new Date(end).toISOString(),
          lastCustomerReplyAcknowledgedAt:acknowledged?new Date(ack).toISOString():"",
          lastCustomerReplyAckApproxMs:acknowledged&&Number.isFinite(eventAt)&&eventAt>0&&eventAt<=ack+60000&&ack-eventAt<=15*60*1000?Math.max(0,ack-eventAt):null
        };
      }
    });
  }
  return {attempt,acknowledge,failProvider,observe,snapshot:()=>({...latest,lastCustomerReplyFailureAt,lastCustomerReplySuccessAt,lastCustomerReplyFailureUnresolved})};
}
module.exports={createCustomerReplyObservation};
