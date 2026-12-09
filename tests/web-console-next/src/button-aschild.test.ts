import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "@web-console-next/components/ui/button";

/**
 * `<Button asChild>` renders through Radix `Slot`, which requires exactly ONE
 * React element child (it runs `React.Children.only`). A button that emits a
 * `{loading ? <Spinner/> : null}` sibling under `asChild` makes `Slot` throw
 * the moment it renders, even when the sibling is `null`: that crashed a whole
 * page of the baseline. The app uses `asChild` for buttons that are links
 * (not-found, the error screen), so the single-child contract stays locked.
 *
 * These tests render the real Button via `react-dom/server`.
 */
describe("Button asChild", () => {
  it("renders a single-child Slot without throwing and preserves the child element", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Button,
        { asChild: true },
        React.createElement("a", { href: "/w/acme/home" }, "Back to Home"),
      ),
    );
    // Slot merges Button's classes onto the child <a> rather than throwing.
    expect(html).toContain("Back to Home");
    expect(html).toContain('href="/w/acme/home"');
    expect(html).toContain("<a ");
    expect(html).not.toContain("<button");
  });

  it("renders a normal button with its label", () => {
    const html = renderToStaticMarkup(React.createElement(Button, {}, "Save"));
    expect(html).toContain("Save");
    expect(html).toContain("<button");
  });

  it("shows a leading spinner on a real button when loading", () => {
    const html = renderToStaticMarkup(React.createElement(Button, { loading: true }, "Save"));
    expect(html).toContain("animate-spin");
  });

  it("never injects a spinner under asChild (would break the single-child Slot)", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Button,
        { asChild: true, loading: true },
        React.createElement("a", { href: "/x" }, "Go"),
      ),
    );
    expect(html).toContain("Go");
    expect(html).not.toContain("animate-spin");
  });
});
