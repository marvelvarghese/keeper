import { slackWebhookUrl } from "@saas/contracts/slack";
import { slackFormErrors, slackStatusText } from "@web-console-next/lib/slack";

const URL_OK = ["https://hooks.slack.com/services", "T0AB", "B0CD", "xyz123"].join("/");

describe("a Slack channel in Settings (KU-6)", () => {
  it("takes only an incoming-webhook URL", () => {
    expect(slackWebhookUrl(` ${URL_OK}\n`)).toBe(URL_OK);
    for (const bad of [
      "",
      null,
      { toString: () => URL_OK },
      URL_OK.replace("https", "http"),
      URL_OK.replace("hooks.slack.com", "hooks.slack.com.evil.example"),
      URL_OK.replace("hooks.slack.com", "hooks.slack.com@evil.example"),
      URL_OK.replace("hooks.slack.com", "hooks.slack.com:8443"),
      URL_OK.replace("services", "workflows"),
      URL_OK.replace("services", "services/.."),
      `${URL_OK}?a=1`,
      `${URL_OK}#x`,
      `${URL_OK}/more`,
      `x${URL_OK}`,
      `https://evil.example/\n${URL_OK}`,
      `${URL_OK}\nhttps://evil.example`,
    ]) {
      expect(slackWebhookUrl(bad)).toBeNull();
    }
  });
  it("says what is wrong, and lets a stored URL stay", () => {
    expect(slackFormErrors({ name: " ", url: "x" }, false)).toEqual({ name: expect.any(String), url: expect.any(String) });
    expect(slackFormErrors({ name: "#ops", url: "" }, false)).toEqual({ url: expect.any(String) });
    expect(slackFormErrors({ name: "#ops", url: "" }, true)).toEqual({});
    expect(slackFormErrors({ name: "#ops", url: URL_OK }, true)).toEqual({});
  });
  it("says when it last posted, or why it is off", () => {
    const ago = () => "2 hours ago";
    expect(slackStatusText({ enabled: true, disabledReason: null, lastUsedAt: null }, ago)).toBe("Nothing posted yet");
    expect(slackStatusText({ enabled: true, disabledReason: null, lastUsedAt: "x" }, ago)).toBe("Last message 2 hours ago");
    expect(slackStatusText({ enabled: false, disabledReason: "channel_archived", lastUsedAt: "x" }, ago)).toMatch(/^Off: the channel is archived/);
  });
});
