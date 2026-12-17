import type { LoaderFunctionArgs } from "react-router";
import { loader as loadCustomerDirectory } from "./customers._index";

export function loader(args: LoaderFunctionArgs) {
  return loadCustomerDirectory(args, "pending-inactive");
}

export { default } from "./customers._index";
