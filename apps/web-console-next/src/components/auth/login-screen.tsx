"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession, readStoredToken } from "@/lib/session";
import { createClient, wrap } from "@/lib/api";
import { appName } from "@/lib/app-config";
import { CODE_LENGTH, enterTheCode, needsNewCode, normalizeCode, signInErrorMessage } from "@/lib/auth-errors";
import { readAtProvider, stashAttempt, stashReturnTo, writeAtProvider } from "@/lib/local-state";
import { isEmail } from "@/lib/members";
import { signInIntentFor } from "@/lib/redirect";
import { resolveLanding } from "@/lib/resolve-landing";
import { LOGIN_PATH, SIGNUP_PATH } from "@/lib/routes";
import { callbackAddress, newAttempt } from "@/lib/sign-in-attempt";
import { FieldError } from "./centered";
import { AuthShell } from "./auth-shell";
import { PROVIDER_ICONS } from "./provider-icons";

/** Where a sign-in that leaves now comes back to, which only this tab can then use. */
function leave(): string {
  const attempt = newAttempt();
  stashAttempt(attempt);
  return callbackAddress(window.location.origin, attempt);
}

interface Challenge {
  id: string;
  email: string;
  /** The code itself, which only an API running with debug delivery returns. */
  devCode: string | null;
  /** How many digits the code has (KR-14). */
  codeLength: number;
  /** Asked for from the code step, to replace one that was no use any more. */
  renewed?: boolean;
}

/**
 * Sign in: an email, then the code of digits sent to it. There are no
 * passwords, so signing up is the same flow: a new email is a new account.
 * `/signup` shows this screen with words for somebody new. Providers the API
 * reports as configured get a button above the email field.
 */
export function LoginScreen({ mode = "login" }: { mode?: "login" | "signup" }) {
  const router = useRouter();
  const query = useSearchParams();
  const next = query.get("next");
  const { client, target, setToken } = useSession();
  // Somebody headed for an invitation is signing in to join that workspace:
  // the API is told, so a first sign-in does not also make them their own.
  const intent = signInIntentFor(next);

  // Somebody already signed in has no business here: send them into the app.
  // Checked once, on mount; a sign-in on this screen navigates by itself.
  const [leaving, setLeaving] = React.useState(false);
  const checked = React.useRef(false);
  React.useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    if (!readStoredToken()) return;
    setLeaving(true);
    void resolveLanding(client, next).then((path) => router.replace(path));
  }, [client, next, router]);

  // Only providers the API says are configured get a button. The form waits
  // for the answer (one small request) so the buttons never push it down.
  const providers = useQuery({
    queryKey: ["oauthProviders", target.url],
    queryFn: async () => (await client.auth.listOAuthProviders()).providers,
    retry: false,
    staleTime: 5 * 60_000,
  });

  const [challenge, setChallenge] = React.useState<Challenge | null>(null);
  const [email, setEmail] = React.useState("");

  const signedIn = React.useCallback(
    async (token: string) => {
      setToken(token);
      router.replace(await resolveLanding(createClient(target, token), next));
    },
    [next, router, setToken, target],
  );

  const startOAuth = (providerId: string) => {
    stashReturnTo(next);
    window.location.href = client.auth.oauthStartUrl(
      providerId,
      leave(),
      intent,
    );
  };

  const name = appName();
  const keepNext = next ? `?next=${encodeURIComponent(next)}` : "";
  const words =
    mode === "signup"
      ? {
          heading: "Create your account",
          sub: `Start a ${name} workspace with your email. There's no password: we email you a code.`,
          switchPrompt: "Already have an account?",
          switchLabel: "Log in",
          switchHref: `${LOGIN_PATH}${keepNext}`,
        }
      : {
          heading: "Welcome back",
          phoneHeading: "Write it down.\nFind it again.",
          sub: `Log in to ${name} with your email. We'll email you a code.`,
          switchPrompt: `New to ${name}?`,
          switchLabel: "Create an account",
          switchHref: `${SIGNUP_PATH}${keepNext}`,
        };

  return (
    <AuthShell name={name} {...words}>
      {/* Once a code is on its way the code step stays mounted: signing in
          swaps the session, which clears the query cache and sends the
          providers query back to pending, and a skeleton here would remount
          the step with an empty field before the app navigates. */}
      {leaving || (providers.isPending && !challenge) ? (
        <div aria-busy>
          <Skeleton className="h-4 w-10" />
          <Skeleton className="mt-1.5 h-9 w-full" />
          <Skeleton className="mt-3 h-8 w-full" />
        </div>
      ) : challenge ? (
        <CodeStep
          key={challenge.id}
          challenge={challenge}
          intent={intent}
          onSignedIn={signedIn}
          onChallenge={setChallenge}
          onBack={() => setChallenge(null)}
        />
      ) : (
        <>
          {providers.data && providers.data.length > 0 ? (
            <div className="mb-5">
              <div className="space-y-2">
                {providers.data.map((p) => (
                  <Button
                    key={p.id}
                    variant="secondary"
                    className="w-full"
                    onClick={() => startOAuth(p.id)}
                  >
                    {PROVIDER_ICONS[p.id] ?? null}
                    Continue with {p.displayName}
                  </Button>
                ))}
              </div>
              <div className="mt-5 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
            </div>
          ) : null}
          <EmailStep
            email={email}
            next={next}
            intent={intent}
            // KT-6: back from an identity provider that failed, by "Use an email code instead".
            codeOnly={query.get("with") === "code"}
            onEmailChange={setEmail}
            onChallenge={setChallenge}
          />
        </>
      )}
    </AuthShell>
  );
}

function EmailStep({
  email,
  next,
  intent,
  codeOnly,
  onEmailChange,
  onChallenge,
}: {
  email: string;
  next: string | null;
  intent: "invite" | undefined;
  codeOnly: boolean;
  onEmailChange: (value: string) => void;
  onChallenge: (challenge: Challenge) => void;
}) {
  const { client } = useSession();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The provider's name, while the browser is on its way there.
  const [leavingFor, setLeavingFor] = React.useState<string | null>(null);
  // Sent to a provider before and never back from it: it may be down, and a
  // code is another way in where the workspace allows one.
  const [stuck, setStuck] = React.useState(false);
  React.useEffect(() => setStuck(readAtProvider()), []);

  // Back from the provider's page with the browser's Back: the page may come
  // out of its cache exactly as it was left.
  React.useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      setLeavingFor(null);
      setBusy(false);
      setStuck(readAtProvider());
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  /** True once the browser is on its way to the email's identity provider. */
  const leaveForProvider = async (address: string): Promise<boolean> => {
    const r = await wrap(() =>
      client.auth.ssoStart({ email: address, returnTo: leave(), ...(intent ? { intent } : {}) }),
    );
    if (!r.ok || !r.data.sso) return false;
    stashReturnTo(next);
    writeAtProvider(true);
    setLeavingFor(r.data.name);
    window.location.href = r.data.redirectUrl;
    return true;
  };

  const submit = async (e: React.FormEvent, withCode = codeOnly) => {
    e.preventDefault();
    const address = email.trim();
    if (!isEmail(address)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    // KT-6: this email's workspace may have an identity provider. When that
    // cannot be asked, a code is tried: the API refuses one where it must.
    if (!withCode && (await leaveForProvider(address))) return;
    const r = await wrap(() => client.auth.loginStart({ email: address }));
    if (withCode && !r.ok && r.error.code === "sso_required" && (await leaveForProvider(address))) return;
    setBusy(false);
    if (!r.ok) {
      setError(signInErrorMessage(r.error, "email"));
      return;
    }
    onChallenge({
      id: r.data.challengeId,
      email: address,
      devCode: r.data.delivery.code ?? null,
      codeLength: r.data.delivery.codeLength ?? CODE_LENGTH,
    });
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <Label htmlFor="email">Email</Label>
      <Input
        id="email"
        type="email"
        name="email"
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus
        className="mt-1.5"
        placeholder="you@example.com"
        value={email}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "email-error" : undefined}
        onChange={(e) => {
          onEmailChange(e.target.value);
          if (error) setError(null);
        }}
      />
      <FieldError id="email-error">{error}</FieldError>
      <Button type="submit" className="mt-3 w-full" loading={busy}>
        {leavingFor ? `Continuing with ${leavingFor}` : "Continue"}
      </Button>
      {stuck && !codeOnly && !leavingFor ? (
        <Button variant="quiet" className="mt-2 w-full" disabled={busy} onClick={(e) => void submit(e, true)}>
          Use an email code instead
        </Button>
      ) : null}
    </form>
  );
}

function CodeStep({
  challenge,
  intent,
  onSignedIn,
  onChallenge,
  onBack,
}: {
  challenge: Challenge;
  intent: "invite" | undefined;
  onSignedIn: (token: string) => Promise<void>;
  onChallenge: (challenge: Challenge) => void;
  onBack: () => void;
}) {
  const { client } = useSession();
  const [code, setCode] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // KR-13: the code can't be used any more, so a new one is offered.
  const [dead, setDead] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  // The code a request is in flight for, so typing the last digit and
  // pressing Enter do not both send it.
  const sending = React.useRef<string | null>(null);

  // A refused code leaves the field ready to be typed over.
  React.useEffect(() => {
    if (!error) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [error]);

  const submit = async (value: string) => {
    if (value.length !== challenge.codeLength) {
      setError(enterTheCode(challenge.codeLength));
      return;
    }
    if (sending.current === value) return;
    sending.current = value;
    setBusy(true);
    setError(null);
    const r = await wrap(() =>
      client.auth.loginComplete({ challengeId: challenge.id, code: value, ...(intent ? { intent } : {}) }),
    );
    if (!r.ok) {
      sending.current = null;
      setBusy(false);
      setError(signInErrorMessage(r.error, "code", challenge.codeLength));
      setDead(needsNewCode(r.error));
      return;
    }
    // Stay busy, with the code in place: the next thing the person sees is
    // the app. The field is never cleared on success.
    try {
      await onSignedIn(r.data.token);
    } catch {
      sending.current = null;
      setBusy(false);
      setError("Something went wrong. Try again.");
    }
  };

  const sendNew = async () => {
    setBusy(true);
    setError(null);
    const r = await wrap(() => client.auth.loginStart({ email: challenge.email }));
    if (r.ok) {
      onChallenge({ id: r.data.challengeId, email: challenge.email, devCode: r.data.delivery.code ?? null, codeLength: r.data.delivery.codeLength ?? CODE_LENGTH, renewed: true });
      return;
    }
    setBusy(false);
    setError(signInErrorMessage(r.error, "email"));
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void (dead ? sendNew() : submit(code));
      }}
    >
      <Label htmlFor="code" className="break-words text-sm font-normal">
        Enter the code we sent to <span className="text-foreground">{challenge.email}</span>
      </Label>
      <Input
        ref={inputRef}
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={challenge.codeLength}
        autoFocus
        className="mt-2 font-mono tracking-[0.3em]"
        placeholder={"0".repeat(challenge.codeLength)}
        value={code}
        disabled={busy}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "code-error" : challenge.devCode ? "dev-code" : undefined}
        onChange={(e) => {
          const value = normalizeCode(e.target.value, challenge.codeLength);
          setCode(value);
          if (error) setError(null);
          if (value.length === challenge.codeLength) void submit(value);
        }}
      />
      <FieldError id="code-error">{error}</FieldError>
      {challenge.renewed && !error ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          We sent you a new code.
        </p>
      ) : null}
      {challenge.devCode ? (
        <p id="dev-code" className="mt-2 text-xs text-muted-foreground">
          Dev code: <span className="font-mono">{challenge.devCode}</span>
        </p>
      ) : null}
      <Button type="submit" className="mt-3 w-full" loading={busy}>
        {dead ? "Send a new code" : "Continue"}
      </Button>
      <Button variant="quiet" className="mt-2 w-full" disabled={busy} onClick={onBack}>
        Use a different email
      </Button>
    </form>
  );
}
