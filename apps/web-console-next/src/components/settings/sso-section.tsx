"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import type {
  ListOrgDomainsResponse,
  ListSsoConnectionsResponse,
  PublicOrgDomain,
  PublicSsoConnection,
  SsoProtocol,
  SsoRole,
  UpdateOrgDomainRequest,
  UpdateSsoConnectionRequest,
} from "@saas/contracts/sso";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { roleLabel } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { certificatesIn, connectionLine, PROTOCOL_LABELS, ssoErrorLine, domainLine } from "@/lib/sso";
import { Field } from "./field";
import { SecretField } from "./secret-field";
import { Toggle } from "./toggle";

/** KT-6: Settings → Security, the workspace's email domains and its identity provider. */
export function SsoSection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const domains = useQuery<ListOrgDomainsResponse>({ queryKey: qk.orgDomains(workspace.id), queryFn: () => client.sso.listDomains(workspace.id) });
  const connections = useQuery<ListSsoConnectionsResponse>({
    queryKey: qk.ssoConnections(workspace.id),
    queryFn: () => client.sso.listConnections(workspace.id),
  });
  if (domains.isLoading || connections.isLoading)
    return (
      <div aria-busy className="mt-8 space-y-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  if (!domains.data || !connections.data)
    return (
      <div className="mt-8">
        <p className="text-muted-foreground">Couldn&apos;t load the sign-in settings.</p>
        <Button
          variant="secondary"
          className="mt-3"
          onClick={() => {
            void domains.refetch();
            void connections.refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  return (
    <>
      <Domains domains={domains.data.domains} />
      <Connections {...connections.data} />
    </>
  );
}

const menuButton =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover touch:h-10 touch:w-10";

function RoleSelect({ label, value, disabled, onChange }: { label: string; value: SsoRole; disabled?: boolean; onChange: (role: SsoRole) => void }) {
  return (
    <Select value={value} disabled={disabled ?? false} onValueChange={(v) => onChange(v as SsoRole)}>
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="viewer">{roleLabel("viewer")}</SelectItem>
        <SelectItem value="builder">{roleLabel("builder")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

// ── Email domains ───────────────────────────────────────────────────────────

function Domains({ domains }: { domains: PublicOrgDomain[] }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const errorId = React.useId();

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || name.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      await client.sso.addDomain(workspace.id, name.trim());
      setName("");
      await qc.invalidateQueries({ queryKey: qk.orgDomains(workspace.id) });
    } catch (err) {
      setError(ssoErrorLine(err, "Couldn't add the domain. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Email domains" className="mt-8">
      <h3 className="text-sm font-semibold">Email domains</h3>
      <p className="mt-1 text-sm text-muted-foreground">Prove that a domain is yours, then let its people join, or sign them in through your identity provider.</p>
      <ul>
        {domains.map((d) => (
          <DomainRow key={d.id} domain={d} />
        ))}
      </ul>
      <form onSubmit={(e) => void add(e)} noValidate className="mt-3 flex flex-wrap gap-2">
        <Input
          aria-label="Domain"
          placeholder="example.com"
          autoCapitalize="none"
          spellCheck={false}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          className="min-w-[160px] flex-1"
        />
        <Button type="submit" variant="secondary" loading={busy} disabled={name.trim() === ""}>
          Add domain
        </Button>
      </form>
      {error ? (
        <p id={errorId} role="alert" className="mt-1.5 text-xs text-destructive-strong">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function DomainRow({ domain: d }: { domain: PublicOrgDomain }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<"require" | "remove" | null>(null);

  // Shown once the server has said yes, as the rest of Security is.
  const run = async (work: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(ssoErrorLine(err, failed));
    } finally {
      await qc.invalidateQueries({ queryKey: qk.orgDomains(workspace.id) });
      setBusy(false);
    }
  };
  const save = (change: UpdateOrgDomainRequest) => run(() => client.sso.updateDomain(workspace.id, d.id, change), "Couldn't save the setting. Try again.");
  const verify = () =>
    run(async () => {
      await client.sso.verifyDomain(workspace.id, d.id);
      toast(`${d.domain} is verified`);
    }, "Couldn't check the domain. Try again.");

  return (
    <li className="border-b py-3">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 truncate text-sm">
          <span className="font-medium">{d.domain}</span>
          <span className="ml-2 text-muted-foreground">{domainLine(d)}</span>
        </p>
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`Actions for ${d.domain}`} className={menuButton}>
            <Ellipsis className="h-4 w-4" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem destructive onSelect={() => setAsking("remove")}>
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {d.verifiedAt && d.recordMissingSince ? (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-muted-foreground">Keeper no longer finds this domain&apos;s TXT record. Put it back within three days, or its people can&apos;t join or use single sign-on.</p>
          <Field label="Name">
            <SecretField label="Record name" value={d.record.name} />
          </Field>
          <Field label="Value">
            <SecretField label="Record value" value={d.record.value} />
          </Field>
        </div>
      ) : null}
      {d.verifiedAt ? (
        <div className="[&>div:last-child]:border-b-0 [&>div:last-child]:pb-0">
          <Toggle
            label="Let its people join"
            hint={`Someone who signs up with an email at ${d.domain} joins this workspace without an invitation.`}
            checked={d.autoJoin}
            disabled={busy}
            onChange={(autoJoin) => void save({ autoJoin })}
          >
            {d.autoJoin ? (
              <div className="mt-2 flex items-center gap-3">
                <span className="text-sm text-muted-foreground">They join as</span>
                <RoleSelect label={`Role for people who join from ${d.domain}`} value={d.autoJoinRole} disabled={busy} onChange={(autoJoinRole) => void save({ autoJoinRole })} />
              </div>
            ) : null}
          </Toggle>
          <Toggle
            label="Require single sign-on"
            hint={`People with an email at ${d.domain} sign in through your identity provider and no other way.`}
            checked={d.requireSso}
            disabled={busy}
            onChange={(requireSso) => (requireSso ? setAsking("require") : void save({ requireSso }))}
          />
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-muted-foreground">Add this TXT record where the domain&apos;s DNS is managed, then verify it. Keep it there afterwards: Keeper checks it about once a day.</p>
          <Field label="Name">
            <SecretField label="Record name" value={d.record.name} />
          </Field>
          <Field label="Value">
            <SecretField label="Record value" value={d.record.value} />
          </Field>
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void verify()}>
            Verify
          </Button>
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive-strong">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={asking === "require"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Require single sign-on for ${d.domain}?`}
        description="Email codes and other ways of signing in stop working for its people, you included. If your identity provider goes down, they can't sign in until it is back. Whoever is signed in now stays signed in."
        confirmLabel="Require"
        onConfirm={() => save({ requireSso: true })}
      />
      <ConfirmDialog
        open={asking === "remove"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Remove ${d.domain}?`}
        description={d.verifiedAt ? "Its people can no longer join by email or sign in through your identity provider. Nobody loses their place in the workspace." : "You can add it again; it gets a new record."}
        confirmLabel="Remove"
        onConfirm={() => run(() => client.sso.removeDomain(workspace.id, d.id), "Couldn't remove the domain. Try again.")}
      />
    </li>
  );
}

// ── The identity provider ───────────────────────────────────────────────────

function Connections({ connections, oidcAvailable, canChange }: ListSsoConnectionsResponse) {
  const [adding, setAdding] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const open = connections.find((c) => c.id === openId) ?? null;
  return (
    <section aria-label="Single sign-on" className="mt-8">
      <h3 className="text-sm font-semibold">Single sign-on</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        People at a verified domain sign in through your identity provider, such as Okta or Entra ID, and join this workspace the first time.
        {canChange ? "" : " Only an owner can change this."}
      </p>
      <ul>
        {connections.map((c) => (
          <ConnectionRow key={c.id} connection={c} canChange={canChange} onOpen={() => setOpenId(c.id)} />
        ))}
      </ul>
      {canChange ? (
        adding ? (
          <NewConnection
            oidcAvailable={oidcAvailable}
            onDone={(id) => {
              setAdding(false);
              // Its settings are next: what to enter at the provider, and what the provider says.
              if (id) setOpenId(id);
            }}
          />
        ) : (
          <Button variant="secondary" className="mt-3" onClick={() => setAdding(true)}>
            Add connection
          </Button>
        )
      ) : connections.length === 0 ? (
        <p className="mt-3 text-sm text-faint">No connections</p>
      ) : null}
      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpenId(null)}>
        <DialogContent aria-describedby={undefined} className="max-h-[85dvh] max-w-[520px] grid-cols-[minmax(0,1fr)] overflow-y-auto">
          <DialogTitle className="truncate pr-8">{open?.name}</DialogTitle>
          {open ? <ConnectionSettings key={open.id} connection={open} onClose={() => setOpenId(null)} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ConnectionRow({ connection: c, canChange, onOpen }: { connection: PublicSsoConnection; canChange: boolean; onOpen: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<"on" | "remove" | null>(null);
  const run = async (work: () => Promise<unknown>, failed: string) => {
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(ssoErrorLine(err, failed));
    } finally {
      await qc.invalidateQueries({ queryKey: qk.ssoConnections(workspace.id) });
    }
  };
  const turn = (status: "active" | "disabled") => run(() => client.sso.updateConnection(workspace.id, c.id, { status }), "Couldn't change the connection. Try again.");
  return (
    <li className="border-b py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{c.name}</p>
          <p className="text-sm text-muted-foreground">{connectionLine(c)}</p>
        </div>
        {canChange ? (
          <>
            <Button variant="secondary" size="sm" aria-label={`Settings of ${c.name}`} onClick={onOpen}>
              Settings
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger aria-label={`Actions for ${c.name}`} className={menuButton}>
                <Ellipsis className="h-4 w-4" aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => (c.status === "active" ? void turn("disabled") : setAsking("on"))}>{c.status === "active" ? "Turn off" : "Turn on"}</DropdownMenuItem>
                <DropdownMenuItem destructive onSelect={() => setAsking("remove")}>
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive-strong">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={asking === "on"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Turn on ${c.name}?`}
        description="People at your verified domains are sent to it when they log in. Until you require it, they can still use an email code if it fails."
        confirmLabel="Turn on"
        onConfirm={() => turn("active")}
      />
      <ConfirmDialog
        open={asking === "remove"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Remove ${c.name}?`}
        description="People go back to signing in with an email code. Nobody loses their place in the workspace."
        confirmLabel="Remove"
        onConfirm={() => run(() => client.sso.removeConnection(workspace.id, c.id), "Couldn't remove the connection. Try again.")}
      />
    </li>
  );
}

function NewConnection({ oidcAvailable, onDone }: { oidcAvailable: boolean; onDone: (id: string | null) => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [protocol, setProtocol] = React.useState<SsoProtocol>(oidcAvailable ? "oidc" : "saml");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || name.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      const { connection } = await client.sso.createConnection(workspace.id, { protocol, name: name.trim() });
      await qc.invalidateQueries({ queryKey: qk.ssoConnections(workspace.id) });
      onDone(connection.id);
    } catch (err) {
      setError(ssoErrorLine(err, "Couldn't add the connection. Try again."));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="mt-3">
      <div className="flex flex-wrap gap-2">
        <Input autoFocus aria-label="Name of the connection" placeholder="Okta" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className="min-w-[140px] flex-1" />
        <Select value={protocol} onValueChange={(v) => setProtocol(v as SsoProtocol)}>
          <SelectTrigger aria-label="Protocol">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="oidc" disabled={!oidcAvailable}>
              {PROTOCOL_LABELS.oidc}
            </SelectItem>
            <SelectItem value="saml">{PROTOCOL_LABELS.saml}</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="quiet" disabled={busy} onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} disabled={name.trim() === ""}>
          Add
        </Button>
      </div>
      {oidcAvailable ? null : <p className="mt-1.5 text-xs text-muted-foreground">OpenID Connect isn&apos;t set up on this Keeper instance.</p>}
      {error ? (
        <p role="alert" className="mt-1.5 text-xs text-destructive-strong">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function ConnectionSettings({ connection: c, onClose }: { connection: PublicSsoConnection; onClose: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const ids = { name: React.useId(), a: React.useId(), b: React.useId(), c: React.useId() };
  const [name, setName] = React.useState(c.name);
  const [role, setRole] = React.useState<SsoRole>(c.defaultRole);
  const [issuer, setIssuer] = React.useState(c.oidc?.issuer ?? "");
  const [clientId, setClientId] = React.useState(c.oidc?.clientId ?? "");
  const [secret, setSecret] = React.useState("");
  const [acceptUnverified, setAcceptUnverified] = React.useState(c.oidc?.acceptUnverifiedEmail ?? false);
  const [entityId, setEntityId] = React.useState(c.saml?.entityId ?? "");
  const [ssoUrl, setSsoUrl] = React.useState(c.saml?.ssoUrl ?? "");
  const [certificates, setCertificates] = React.useState(c.saml?.certificates.join("\n") ?? "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const change: UpdateSsoConnectionRequest = { name, defaultRole: role };
    // Only what was changed: a draft may be named before it is filled in.
    if (c.oidc && (issuer !== c.oidc.issuer || clientId !== c.oidc.clientId || secret || acceptUnverified !== c.oidc.acceptUnverifiedEmail))
      change.oidc = { issuer, clientId, acceptUnverifiedEmail: acceptUnverified, ...(secret ? { clientSecret: secret } : {}) };
    if (c.saml && (entityId !== c.saml.entityId || ssoUrl !== c.saml.ssoUrl || certificates !== c.saml.certificates.join("\n")))
      change.saml = { entityId, ssoUrl, certificates: certificatesIn(certificates) };
    try {
      await client.sso.updateConnection(workspace.id, c.id, change);
      await qc.invalidateQueries({ queryKey: qk.ssoConnections(workspace.id) });
      toast("Connection saved");
      onClose();
    } catch (err) {
      setError(ssoErrorLine(err, "Couldn't save the connection. Try again."));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} noValidate className="space-y-5">
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Enter {c.saml ? "these" : "this"} at your identity provider.</p>
        <Field label={c.saml ? "Assertion consumer service URL" : "Redirect URL"}>
          <SecretField label={c.saml ? "Assertion consumer service URL" : "Redirect URL"} value={c.provider.redirectUrl} />
        </Field>
        {c.provider.entityId ? (
          <Field label="Entity ID, also the address of Keeper's metadata">
            <SecretField label="Keeper's entity ID" value={c.provider.entityId} />
          </Field>
        ) : null}
        {c.saml ? <p className="text-xs text-muted-foreground">The name ID must be the person&apos;s email, and both the response and the assertion must be signed.</p> : null}
      </div>
      <div className="space-y-3 border-t pt-4">
        <p className="text-sm text-muted-foreground">Then enter what it gives you.</p>
        {c.oidc ? (
          <>
            <Field label="Issuer" htmlFor={ids.a}>
              <Input id={ids.a} type="url" placeholder="https://example.okta.com" spellCheck={false} value={issuer} onChange={(e) => setIssuer(e.target.value)} />
            </Field>
            <Field label="Client ID" htmlFor={ids.b}>
              <Input id={ids.b} autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} />
            </Field>
            <Field label="Client secret" htmlFor={ids.c}>
              <Input
                id={ids.c}
                type="password"
                autoComplete="new-password"
                placeholder={c.oidc.hasClientSecret ? "Saved. Enter a new one to replace it." : ""}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </Field>
            <div className="[&>div]:border-b-0 [&>div]:py-0">
              <Toggle
                label="Trust emails it doesn't confirm"
                hint="Entra ID needs this. Turn it on only if people can't change their own email address at your provider: someone who can could sign in as anyone at your domains."
                checked={acceptUnverified}
                disabled={busy}
                onChange={setAcceptUnverified}
              />
            </div>
          </>
        ) : (
          <>
            <Field label="Entity ID" htmlFor={ids.a}>
              <Input id={ids.a} spellCheck={false} value={entityId} onChange={(e) => setEntityId(e.target.value)} />
            </Field>
            <Field label="Sign-in URL" htmlFor={ids.b}>
              <Input id={ids.b} type="url" spellCheck={false} value={ssoUrl} onChange={(e) => setSsoUrl(e.target.value)} />
            </Field>
            <Field label="Signing certificate. Paste both while it changes" htmlFor={ids.c}>
              <textarea
                id={ids.c}
                rows={5}
                spellCheck={false}
                placeholder="-----BEGIN CERTIFICATE-----"
                value={certificates}
                onChange={(e) => setCertificates(e.target.value)}
                className="w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </Field>
          </>
        )}
      </div>
      <div className="space-y-3 border-t pt-4">
        <Field label="Name, as people see it when they log in" htmlFor={ids.name}>
          <Input id={ids.name} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Someone new joins as">
          <RoleSelect label="Role for someone new" value={role} onChange={setRole} />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive-strong">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}
