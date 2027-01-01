import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Topbar } from "@web-console-next/components/app/topbar";
import { TooltipProvider } from "@web-console-next/components/ui/tooltip";

/**
 * A screen portals its breadcrumb into the box that also shows the title. React
 * writes a bare string child by setting the box's textContent, which removes
 * the portalled breadcrumb behind React's back; taking the breadcrumb away then
 * throws, and going from a page to Home replaced the whole app by the error
 * screen. So the title must be an element, never bare text in the box.
 */
function titleBox(title: string): string {
  const html = renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(Topbar, { title, scrolled: false, onOpenSidebar: () => {} }),
    ),
  );
  const box = /<div [^>]*class="app-topbar-path flex min-w-0 flex-1[^"]*"[^>]*>(.*?)<\/div>/.exec(html);
  if (!box) throw new Error("the title box was not found");
  return box[1] ?? "";
}

describe("Topbar title", () => {
  it("is an element, not bare text beside a portalled breadcrumb", () => {
    expect(titleBox("Home")).toMatch(/^<span[^>]*>Home<\/span>$/);
  });

  it("leaves the box empty when the screen brings its own breadcrumb", () => {
    expect(titleBox("")).toBe("");
  });
});
