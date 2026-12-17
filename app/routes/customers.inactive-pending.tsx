import type { LoaderFunctionArgs } from "react-router";
import { loadCustomerDirectory } from "./customers._index";

export function loader(args: LoaderFunctionArgs) {
  return loadCustomerDirectory(args, true);
}

export { default } from "./customers._index";
