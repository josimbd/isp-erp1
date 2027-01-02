import type {Catalog} from "./registry.server";

export function isCatalog(data:unknown):data is Catalog{
 const value=data as Catalog|null;
 return !!value&&Array.isArray(value.packages)&&Array.isArray(value.modules)&&Array.isArray(value.nodes)&&Array.isArray(value.discounts)&&!!value.free;
}
