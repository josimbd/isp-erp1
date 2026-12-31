export type InventoryLabel=Partial<Record<"serial"|"mac"|"model"|"code",string>>;
export type InventoryBarcodeReader={
 deviceMac:(value:string)=>string;
 onuIdentifier:(input:unknown)=>{kind:"mac"|"serial";value:string}|null;
};
export type InventoryScannerProps={camera:boolean;photo:boolean;onApply:(label:InventoryLabel)=>void};
export type InventoryLabelCaptureProps=InventoryScannerProps&{barcode:InventoryBarcodeReader;onClose:()=>void};
