import { existsSync, readFileSync } from "node:fs";
import * as vm from "node:vm";
import { GET } from "@web-console-next/app/manifest.webmanifest/route";
import { DEFAULT_APP_CONFIG } from "@web-console-next/lib/app-config";
import { APPLE_TOUCH_ICON, MANIFEST_ICONS, PWA_START_URL, webManifest } from "@web-console-next/lib/web-manifest";
import { parseLaunchAction } from "@web-console-next/lib/launch-action";

// keeper-offline KN-5: the web app manifest is what makes the app installable
// (Chrome's criteria: a name, start_url, display standalone, a 192 and a 512
// PNG icon), and its icons must exist on disk at the sizes it claims.

const PUBLIC = new URL("../../../apps/web-console-next/public/", import.meta.url);

/** Width and height from a PNG's IHDR chunk (bytes 16–23), after checking the signature. */
function pngSize(file: URL): { width: number; height: number } {
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The PNG's colour type (IHDR byte 9): 6 is truecolour with alpha. */
function colourType(file: URL): number {
  return readFileSync(file)[25]!;
}

describe("the manifest route", () => {
  it("serves the manifest as application/manifest+json", async () => {
    const res = GET();
    expect(res.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    const body = (await res.json()) as ReturnType<typeof webManifest>;
    expect(body).toEqual(webManifest(DEFAULT_APP_CONFIG));
  });
});

describe("webManifest", () => {
  const m = webManifest(DEFAULT_APP_CONFIG);

  it("has the identity Chrome installs by", () => {
    expect(m.id).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.start_url).toBe("/?source=pwa");
    expect(m.start_url).toBe(PWA_START_URL);
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("is named after the configured product, not the repository", () => {
    expect(m.name).toBe("Memorize");
    expect(m.short_name).toBe("Memorize");
    expect(m.description).toBe(DEFAULT_APP_CONFIG.productDescription);
    const other = webManifest({ ...DEFAULT_APP_CONFIG, productName: "acme" });
    expect(other.name).toBe("Acme");
    expect(other.short_name).toBe("Acme");
  });

  it("lists PNG icons 192 and 512, and a maskable 512", () => {
    expect(m.icons).toEqual([
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
  });

  it("has the shortcuts New page and Search, which the app understands", () => {
    expect(m.shortcuts.map((s) => [s.name, s.url])).toEqual([
      ["New page", "/?action=new-page"],
      ["Search", "/?action=search"],
    ]);
    for (const s of m.shortcuts) {
      expect(parseLaunchAction(new URL(s.url, "https://x.test").search)).not.toBeNull();
      for (const icon of s.icons) expect(existsSync(new URL(`.${icon.src}`, PUBLIC))).toBe(true);
    }
  });
});

describe("the icons on disk", () => {
  it.each(MANIFEST_ICONS.map((i) => [i.src, i.sizes] as const))("%s is a %s PNG", (src, sizes) => {
    const file = new URL(`.${src}`, PUBLIC);
    expect(existsSync(file)).toBe(true);
    const { width, height } = pngSize(file);
    expect(`${width}x${height}`).toBe(sizes);
  });

  it("has a 180×180 apple-touch-icon", () => {
    const { width, height } = pngSize(new URL(`.${APPLE_TOUCH_ICON}`, PUBLIC));
    expect([width, height]).toEqual([180, 180]);
  });

  it("are RGBA PNGs", () => {
    for (const src of [...MANIFEST_ICONS.map((i) => i.src), APPLE_TOUCH_ICON]) {
      expect(colourType(new URL(`.${src}`, PUBLIC))).toBe(6);
    }
  });
});

describe("the service worker keeps them", () => {
  it("precaches every icon and the start_url's document", () => {
    const self: Record<string, unknown> = { location: { origin: "https://app.test" } };
    const source = readFileSync(new URL("./sw.js", PUBLIC), "utf8");
    vm.runInNewContext(source, {
      self,
      importScripts: () => {
        throw new Error("none");
      },
      URL,
      setTimeout,
      clearTimeout,
    });
    const sw = self.KEEPER_SW as { assetUrls: string[]; shellUrls: string[] };
    for (const src of [...MANIFEST_ICONS.map((i) => i.src), APPLE_TOUCH_ICON, "/manifest.webmanifest"]) {
      expect(sw.assetUrls).toContain(src);
    }
    expect(sw.shellUrls).toContain(new URL(PWA_START_URL, "https://app.test").pathname);
  });
});
