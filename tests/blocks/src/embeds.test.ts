import { EMBED_FRAME_ORIGINS, embedFor, frameUrlFor, isAllowedFrameUrl } from "@saas/blocks/embeds";

describe("@saas/blocks/embeds (KB-5)", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ?t=1m30s", "youtube", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "youtube", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://vimeo.com/76979871", "vimeo", "https://player.vimeo.com/video/76979871"],
    ["https://vimeo.com/76979871/abcdef1234", "vimeo", "https://player.vimeo.com/video/76979871?h=abcdef1234"],
    ["https://www.loom.com/share/0123456789abcdef0123456789abcdef", "loom", "https://www.loom.com/embed/0123456789abcdef0123456789abcdef"],
    [
      "https://www.figma.com/design/AbCdEf1234567890/My-file?node-id=1-2&t=secret",
      "figma",
      "https://www.figma.com/embed?embed_host=keeper&url=" + encodeURIComponent("https://www.figma.com/design/AbCdEf1234567890/My-file?node-id=1-2"),
    ],
    ["https://www.google.com/maps/embed?pb=!1m18!1m12", "google_maps", "https://www.google.com/maps/embed?pb=!1m18!1m12"],
    ["https://gist.github.com/someone/0123456789abcdef", "gist", "https://gist.github.com/someone/0123456789abcdef.pibb"],
    ["https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC", "spotify", "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC"],
    ["https://excalidraw.com/#json=abcdef123,KEY_xyz-12", "excalidraw", "https://excalidraw.com/#json=abcdef123,KEY_xyz-12"],
    ["https://miro.com/app/board/uXjVO1abc12=/", "miro", "https://miro.com/app/live-embed/uXjVO1abc12=/"],
  ])("%s embeds as %s", (url, provider, embedUrl) => {
    const target = embedFor(url);
    expect(target?.provider).toBe(provider);
    expect(target?.embedUrl).toBe(embedUrl);
    expect(isAllowedFrameUrl(target!.embedUrl)).toBe(true);
  });

  it.each([
    "https://evil.test/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ%22onload%3D",
    "javascript:alert(1)//youtube.com/watch?v=dQw4w9WgXcQ",
    "data:text/html,<script>alert(1)</script>",
    "https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
    "https://vimeo.com/abc",
    "https://www.google.com/maps/place/Somewhere",
    "https://www.google.com/maps/embed?pb=<script>",
    "https://gist.github.com/someone/../../evil",
    // CodePen runs its author's scripts with forms allowed: never framed (KB-5 review).
    "https://codepen.io/someone/pen/abcXYZ",
    // Whitespace and angle brackets the URL parser would drop or keep (KB-5 review).
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&x=>\n\n# Injected",
    "https://youtu.be/dQw4w9WgXcQ\tx",
    "https://youtu.be/dQw4w9WgXcQ?a=<b>",
    "https://www.figma.com/file/../../evil",
    "https://example.com",
    "",
  ])("%s is not embeddable (it stays a bookmark)", (url) => {
    expect(embedFor(url)).toBeNull();
  });

  it("rebuilds the frame's URL from checked parts: a link's own query never reaches the frame", () => {
    expect(embedFor("https://www.loom.com/share/0123456789abcdef0123456789abcdef?t=evil&x=y")?.embedUrl).toBe(
      "https://www.loom.com/embed/0123456789abcdef0123456789abcdef",
    );
  });

  it("frames only what the allow-list derives from the block's url, never a stored embedUrl", () => {
    expect(frameUrlFor({ url: "https://youtu.be/dQw4w9WgXcQ" })).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    // A document edited by hand or by an agent: the stored embedUrl is ignored.
    expect(frameUrlFor({ url: "https://example.com", embedUrl: "https://evil.test/" } as { url: string })).toBeNull();
    expect(frameUrlFor({ url: 42 })).toBeNull();
    expect(isAllowedFrameUrl("https://evil.test/")).toBe(false);
    expect(isAllowedFrameUrl("http://www.youtube-nocookie.com/embed/x")).toBe(false);
    expect(isAllowedFrameUrl("javascript:alert(1)")).toBe(false);
  });

  it("every frame origin is https and has no path", () => {
    for (const origin of EMBED_FRAME_ORIGINS) expect(new URL(origin).origin).toBe(origin);
  });
});
