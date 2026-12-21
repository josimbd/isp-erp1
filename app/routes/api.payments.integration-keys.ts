import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {manageIntegrationKeys} from "../lib/payment-integration-keys.server";
import type {SuiteEnv} from "../lib/payments-suite-policy.server";
export const loader=({context,request}:LoaderFunctionArgs)=>manageIntegrationKeys(context.cloudflare.env as SuiteEnv,request);
export const action=({context,request}:ActionFunctionArgs)=>manageIntegrationKeys(context.cloudflare.env as SuiteEnv,request);
