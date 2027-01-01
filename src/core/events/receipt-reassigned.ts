import {createEventBus} from "../eventBus";
import {publishCustomerUpdate} from "../../../app/lib/customer-updates";

/** A successful correction invalidates both authorized projections. No client
 * identity or receipt data is carried in the event, and no subscriber can
 * initiate another payment or change the outcome of the committed operation. */
export async function receiptReassigned(previous:number,current:number){
  const scope=Symbol();
  const bus=createEventBus(scope);
  const unsubscribe=bus.on("CLIENT_UPDATED","CLIENT_POP",()=>{
    for(const id of new Set([previous,current]))publishCustomerUpdate(id,"payment");
  });
  try{await bus.publish(scope,"CLIENT_UPDATED",{});}
  finally{unsubscribe();}
}
