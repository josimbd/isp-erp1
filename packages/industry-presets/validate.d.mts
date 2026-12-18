export type IndustryPreset={
 categories:string[];
 units:string[];
 features:string[];
 warranties:{name:string;days:number}[];
 products:{key:string;name:string;category:string;unit:string;image_path:string|null}[];
};
export function validIndustryCode(value:unknown):value is string;
export function parseIndustryPreset(raw:unknown):IndustryPreset;
export const blankIndustryCode:'FRESH_BLANK';