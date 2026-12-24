// keeper-release KR-28: the first render over the server's HTML shows nothing
// this device has kept, or it would not match. `renderToString` asks React's
// store hook for the same answer that render gets, so no timing is guessed.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useApiQuery } from "@web-console-next/lib/query";

const KEY = ["workspaces"];

function shown(client: QueryClient): string {
  function Probe() {
    const { data, loading, error } = useApiQuery<string>(KEY, async () => ({ ok: true, data: "asked", meta: { requestId: "req_1", cursor: null } }));
    return createElement("p", null, JSON.stringify({ data, loading, error }));
  }
  return renderToString(createElement(QueryClientProvider, { client }, createElement(Probe))).replace(/&quot;/g, '"');
}

it("is the same with and without records kept on this device", () => {
  const kept = new QueryClient();
  kept.setQueryData(KEY, "kept");
  expect(kept.getQueryData(KEY)).toBe("kept");
  expect(shown(kept)).toBe('<p>{"data":null,"loading":false,"error":null}</p>');
  expect(shown(new QueryClient())).toBe(shown(kept));
});
