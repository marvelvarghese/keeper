// KU-3: Settings → Webhooks, the parts that are not markup.
import { KEEPER_EVENTS } from "@saas/contracts/keeper-events";
import {
  areaState,
  deliveryResultText,
  endpointUrlError,
  eventCountText,
  eventsOf,
  isSelected,
  normalizeSelection,
  selectionOf,
  subscriptionChanges,
  toggleArea,
  toggleEvent,
} from "@web-console-next/lib/webhooks";

const sub = (eventType: string, enabled = true) => ({ id: `whs_${eventType}`, eventType, enabled });

describe("the event picker", () => {
  it("stores a whole area as one subscription, and splits it when one type is unticked", () => {
    let s = toggleArea(new Set(), "comment");
    expect([...s]).toEqual(["comment.*"]);
    s = toggleEvent(s, "comment", "comment.deleted");
    expect([...s].sort()).toEqual(["comment.created", "comment.reopened", "comment.resolved"]);
    expect(areaState(s, "comment")).toBe("some");
    s = toggleEvent(s, "comment", "comment.deleted");
    expect([...s]).toEqual(["comment.*"]);
    expect([...toggleArea(s, "comment")]).toEqual([]);
  });

  it("ticks the rest of a half-ticked area, and leaves other areas and unknown types alone", () => {
    const s = toggleArea(new Set(["page.created", "comment.created", "project.created"]), "page");
    expect([...s].sort()).toEqual(["comment.created", "page.*", "project.created"]);
  });

  it("reads * as every area", () => {
    const s = normalizeSelection(["*"]);
    expect(KEEPER_EVENTS.every((e) => isSelected(s, e.type))).toBe(true);
    expect(eventCountText([sub("*")])).toBe("All events");
  });

  it("writes only the difference", () => {
    expect(subscriptionChanges([sub("page.*"), sub("comment.created")], new Set(["page.*", "file.*"]))).toEqual({
      add: ["file.*"],
      enable: [],
      remove: ["whs_comment.created"],
    });
  });

  it("writes nothing for a selection nobody changed, so `*` keeps what the picker does not show", () => {
    const current = [sub("*")];
    expect(subscriptionChanges(current, selectionOf(current))).toEqual({ add: [], enable: [], remove: [] });
  });

  it("shows a subscription that is off as unticked, and turns it on when ticked", () => {
    const current = [sub("page.*"), sub("comment.*", false)];
    expect([...selectionOf(current)]).toEqual(["page.*"]);
    expect(subscriptionChanges(current, new Set(["page.*", "comment.*"]))).toEqual({ add: [], enable: ["whs_comment.*"], remove: [] });
    expect(subscriptionChanges(current, new Set(["page.*", "file.*"]))).toEqual({ add: ["file.*"], enable: [], remove: [] });
  });

  it("counts what is on", () => {
    expect(eventCountText([])).toBe("No events");
    expect(eventCountText([sub("comment.created"), sub("page.created", false)])).toBe("1 event");
    expect(eventCountText([sub("comment.*"), sub("project.created")])).toBe(`${eventsOf("comment").length + 1} events`);
  });
});

it("checks the URL as the server does", () => {
  expect(endpointUrlError("https://hooks.example.com/keeper?x=1")).toBeNull();
  expect(endpointUrlError("nope")).toContain("Enter");
  expect(endpointUrlError("http://example.com")).toContain("https://");
  expect(endpointUrlError("https://10.0.0.1/")).toContain("public");
  expect(endpointUrlError("https://a:b@example.com/")).toContain("user name");
});

it("words a delivery's result", () => {
  expect(deliveryResultText({ status: "success", httpStatusCode: 204, failureReason: null })).toBe("204");
  expect(deliveryResultText({ status: "retrying", httpStatusCode: 500, failureReason: "HTTP 500" })).toBe("500, trying again");
  expect(deliveryResultText({ status: "failed", httpStatusCode: null, failureReason: "timeout" })).toBe("No answer in 10 seconds");
  expect(deliveryResultText({ status: "failed", httpStatusCode: null, failureReason: "dns" })).toBe("Couldn't connect");
});
