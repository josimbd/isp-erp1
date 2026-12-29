import { test } from "node:test";
import { strict as assert } from "node:assert";
import { calculateDiscountPaisa,invoiceVatPaisa,resolveVat,issuedVatTotal,permanentDiscountPreview,vatRate } from "../app/lib/billing-discount.ts";

test("fixed discount is capped at the invoice amount", () => {
  assert.deepEqual(calculateDiscountPaisa(10000, {type:"fixed",value:15000}, "2026-11-21"), {discountPaisa:10000,payablePaisa:0});
});
test("percent discounts round to integer paisa", () => {
  assert.deepEqual(calculateDiscountPaisa(1001, {type:"percent",value:10}, "2026-11-21"), {discountPaisa:100,payablePaisa:901});
});
test("discount outside effective dates leaves invoice unchanged", () => {
  assert.deepEqual(calculateDiscountPaisa(10000, {type:"fixed",value:500,startsOn:"2026-12-01"}, "2026-11-21"), {discountPaisa:0,payablePaisa:10000});
});
test("invalid discounts and dates fail closed", () => {
  assert.throws(() => calculateDiscountPaisa(10000,{type:"percent",value:101},"2026-11-21"), RangeError);
  assert.throws(() => calculateDiscountPaisa(10000,{type:"fixed",value:-1},"2026-11-21"), RangeError);
  assert.throws(() => calculateDiscountPaisa(10000,{type:"fixed",value:10},"2026-02-30"), RangeError);
});

test("VAT settings respect explicit package rates including zero and authorized overrides",()=>{
 const preset={rate:5,mode:"excluded"} as const;
 assert.deepEqual(resolveVat({rate:null,mode:null},null,preset),preset);
 assert.deepEqual(resolveVat({rate:null,mode:null},{rate:0,mode:"included"},preset),{rate:0,mode:"included"});
 assert.deepEqual(resolveVat({rate:7.5,mode:"included"},{rate:9,mode:"excluded"},preset),{rate:7.5,mode:"included"});
 assert.equal(resolveVat({rate:null,mode:null},null,null),null);
 for(const invalid of ["101","-1","","1.001","NaN"])assert.throws(()=>vatRate(invalid));
});
test("VAT included extracts the tax, excluded adds it once and OFF removes it",()=>{
 assert.deepEqual(invoiceVatPaisa(40000,{rate:5,mode:"excluded"}),{net:40000,vat:2000,total:42000});
 assert.deepEqual(invoiceVatPaisa(40000,{rate:5,mode:"included"}),{net:38095,vat:1905,total:40000});
 assert.deepEqual(invoiceVatPaisa(11,{rate:5,mode:"included"}),{net:10,vat:1,total:11});
 const rule={discount_type:"fixed",discount_value:100,discount_note:"",vat_enabled:1} as const;
 assert.deepEqual(permanentDiscountPreview(500,rule,5,"included"),{base:500,discount:100,net:380.95,vat:19.05,total:400});
 assert.equal(permanentDiscountPreview(500,{...rule,vat_enabled:0},5,"included").total,400);
 assert.equal(issuedVatTotal([{vat_amount:19.05},{vat_amount:.01}]),19.06);
 assert.equal(issuedVatTotal([{vat_amount:19.05},{vat_amount:null}]),null);
});
