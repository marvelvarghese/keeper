import { FILE_MAX_BYTES } from "@saas/contracts/pages";
import {
  createFileUrlCache,
  FILE_TOO_LARGE_MESSAGE,
  FILE_URL_REFRESH_MARGIN_MS,
  parseKeeperFileId,
  validateUploadSize,
} from "@/lib/files";

const ORG = "org_0123456789abcdef0123456789abcdef";
const FILE_ID = "file_abcdef0123456789abcdef0123456789";

describe("lib/files", () => {
  it("parses valid keeper://file/ URIs and ignores everything else", () => {
    expect(parseKeeperFileId(`keeper://file/${FILE_ID}`)).toBe(FILE_ID);
    expect(parseKeeperFileId("https://example.com/a.png")).toBeNull();
    expect(parseKeeperFileId("keeper://file/not-valid")).toBeNull();
    expect(parseKeeperFileId("")).toBeNull();
  });

  it("refuses files over 50 MiB with the expected toast message", () => {
    expect(validateUploadSize({ size: FILE_MAX_BYTES })).toEqual({ ok: true });
    expect(validateUploadSize({ size: FILE_MAX_BYTES + 1 })).toEqual({
      ok: false,
      message: FILE_TOO_LARGE_MESSAGE,
    });
  });

  it("caches signed URLs until five minutes before expiry and deduplicates concurrent requests", async () => {
    let clock = 1_700_000_000_000;
    let calls = 0;
    const cache = createFileUrlCache(
      async (_orgId, fileId) => {
        calls++;
        const exp = new Date(clock + 3600 * 1000).toISOString();
        return {
          downloadUrl: `https://edge.test/v1/files/${fileId}/content?call=${calls}`,
          expiresAt: exp,
        };
      },
      () => clock,
    );

    // Non-keeper URLs pass through untouched
    expect(await cache.resolve(ORG, "https://example.com/pic.png")).toBe("https://example.com/pic.png");
    expect(calls).toBe(0);

    // Concurrent calls deduplicate into one fetch
    const uri = `keeper://file/${FILE_ID}`;
    const [a, b] = await Promise.all([cache.resolve(ORG, uri), cache.resolve(ORG, uri)]);
    expect(a).toBe(`https://edge.test/v1/files/${FILE_ID}/content?call=1`);
    expect(b).toBe(a);
    expect(calls).toBe(1);

    // Still cached 30 minutes later
    clock += 30 * 60 * 1000;
    expect(await cache.resolve(ORG, uri)).toBe(a);
    expect(calls).toBe(1);

    // Refreshes once within five minutes of expiry
    clock += 30 * 60 * 1000 - FILE_URL_REFRESH_MARGIN_MS + 1000;
    const refreshed = await cache.resolve(ORG, uri);
    expect(refreshed).toBe(`https://edge.test/v1/files/${FILE_ID}/content?call=2`);
    expect(calls).toBe(2);
  });
});
