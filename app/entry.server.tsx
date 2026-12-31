import type { AppLoadContext, HandleErrorFunction } from "react-router";
import {observeRouteError} from "../src/core/routeFault.server";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  reactRouterContext: any,
  _loadContext: AppLoadContext,
) {
  let status = responseStatusCode;

  const stream = await renderToReadableStream(
    <ServerRouter context={reactRouterContext} url={request.url} />,
    {
      signal: request.signal,
      onError(error: unknown) {
        status = 500;
        observeRouteError(error,request,_loadContext);
      },
    },
  );

  if (isbot(request.headers.get("user-agent") || "")) {
    await stream.allReady;
  }

  responseHeaders.set("Content-Type", "text/html; charset=utf-8");

  return new Response(stream, {
    headers: responseHeaders,
    status,
  });
}

// React Router loader/render faults remain on their original response path.
export const handleError:HandleErrorFunction=(error,{request,context})=>observeRouteError(error,request,context);
