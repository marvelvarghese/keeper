import { CODE_LENGTH, needsNewCode, normalizeCode, oauthErrorMessage, signInErrorMessage } from "@web-console-next/lib/auth-errors";

describe("normalizeCode", () => {
  it("keeps six digits out of whatever was typed or pasted", () => {
    expect(CODE_LENGTH).toBe(6);
    expect(normalizeCode("123456")).toBe("123456");
    expect(normalizeCode(" 123 456 ")).toBe("123456");
    expect(normalizeCode("12-34-56-78")).toBe("123456");
    expect(normalizeCode("abc")).toBe("");
  });
});

describe("a code of eight digits (KR-14)", () => {
  it("fits whole, and no longer", () => {
    expect(normalizeCode("1234 5678", 8)).toBe("12345678");
    expect(normalizeCode("1234567890", 8)).toBe("12345678");
  });
  it("is what the field asks for", () => {
    expect(signInErrorMessage({ code: "validation_failed", message: "" }, "code", 8)).toBe("Enter the eight-digit code.");
    expect(signInErrorMessage({ code: "validation_failed", message: "" }, "code")).toBe("Enter the six-digit code.");
  });
});

describe("signInErrorMessage", () => {
  it("shows the API's sentence when codes were sent recently, and keeps the code there is", () => {
    const recent = { code: "too_many_codes", message: "Codes were sent to this email recently. You can ask for another in 12 minutes." };
    expect(signInErrorMessage(recent, "email")).toBe(recent.message);
    expect(signInErrorMessage(recent, "code", 8)).toBe(recent.message);
    expect(needsNewCode(recent)).toBe(false);
  });

  it("says the API's own sentence for a refused code", () => {
    expect(signInErrorMessage({ code: "invalid_code", message: "Invalid or expired code" }, "code")).toBe(
      "Invalid or expired code",
    );
  });
  it("asks for a new code only when the old one is no use, and says why codes are paused", () => {
    const dead = { code: "precondition_failed", message: "That code has expired or can't be used any more. Ask for a new one." };
    expect(needsNewCode(dead)).toBe(true);
    expect(signInErrorMessage(dead, "code")).toBe(dead.message);
    expect(needsNewCode({ code: "not_found", message: "That code isn't right." })).toBe(false);
    expect(needsNewCode({ code: "rate_limited", message: "" })).toBe(false);
    const paused = { code: "sign_in_paused", message: "Too many wrong codes were entered for this email. Try again later, or sign in another way." };
    expect(signInErrorMessage(paused, "email")).toBe(paused.message);
  });
  it("has its own line for the ways a request fails", () => {
    expect(signInErrorMessage({ code: "network_error", message: "Failed to fetch" }, "email")).toMatch(/connect/);
    expect(signInErrorMessage({ code: "rate_limited", message: "Too many requests" }, "code")).toMatch(/Too many attempts/);
    expect(signInErrorMessage({ code: "internal_error", message: "Database not configured" }, "email")).toBe(
      "Something went wrong. Try again.",
    );
  });
  it("points at the field for a validation error", () => {
    expect(signInErrorMessage({ code: "validation_failed", message: "Validation failed" }, "email")).toMatch(/email/);
    expect(signInErrorMessage({ code: "validation_failed", message: "Validation failed" }, "code")).toMatch(/six-digit/);
  });
  it("never shows an empty line", () => {
    expect(signInErrorMessage({ code: "weird", message: "" }, "code")).toBe("Something went wrong. Try again.");
  });
});

describe("oauthErrorMessage", () => {
  it("explains the codes the identity worker returns", () => {
    expect(oauthErrorMessage("access_denied")).toBe("Sign-in was cancelled.");
    expect(oauthErrorMessage("email_unverified")).toMatch(/email code/);
  });
  it("falls back for a code it does not know, or none", () => {
    expect(oauthErrorMessage("nope")).toBe("Something went wrong. Try again.");
    expect(oauthErrorMessage(null)).toBe("Something went wrong. Try again.");
  });
});
