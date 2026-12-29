export type BudgetConfig={olt_sfp_tx_dbm:number|null;fiber_loss_db_per_km:number|null;connector_loss_db:number|null;warning_rx_dbm:number|null;critical_rx_dbm:number|null;optical_config_evidence?:unknown};
export type Loss={insertion_loss_db:number;loss_configured:number;custom_loss_db?:number|null;custom_loss_evidence?:unknown};
const valid=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
export function opticalBudget(config:BudgetConfig,losses:Loss[],distanceM:number|null,measuredRx:number|null){
 const threshold=valid(config.warning_rx_dbm)&&valid(config.critical_rx_dbm)&&config.warning_rx_dbm>config.critical_rx_dbm;
 const state=(v:number|null)=>!valid(v)||!threshold?"UNKNOWN":v<config.critical_rx_dbm!?"CRITICAL":v<config.warning_rx_dbm!?"MARGINAL":"SAFE";
 const contributions=losses.map(l=>l.custom_loss_db!==null&&l.custom_loss_db!==undefined?l.custom_loss_evidence&&valid(l.custom_loss_db)&&l.custom_loss_db>=0?l.custom_loss_db:null:l.loss_configured===1&&valid(l.insertion_loss_db)&&l.insertion_loss_db>=0?l.insertion_loss_db:null);
 let estimated:number|null=null;
 if(config.optical_config_evidence&&valid(config.olt_sfp_tx_dbm)&&valid(config.fiber_loss_db_per_km)&&config.fiber_loss_db_per_km>=0&&valid(config.connector_loss_db)&&config.connector_loss_db>=0&&valid(distanceM)&&distanceM>=0&&contributions.every(valid)){
  estimated=Math.round((config.olt_sfp_tx_dbm-contributions.reduce<number>((sum,n)=>sum+n!,0)-(distanceM/1000*config.fiber_loss_db_per_km)-config.connector_loss_db)*100)/100;
 }
 return {estimated_rx_dbm:estimated,estimated_state:state(estimated),measured_rx_dbm:valid(measuredRx)?measuredRx:null,measured_state:state(measuredRx)};
}
