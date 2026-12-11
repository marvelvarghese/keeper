import * as React from "react";
import Link from "next/link";
import { Check, FileText, GitFork, Bot, Users, Sparkles, PenLine } from "lucide-react";
import { KeeperMark } from "@/components/brand/mark";
import { LOGIN_PATH, SIGNUP_PATH } from "@/lib/routes";
import { BrandLockup, CoverArt } from "./brand";
import { PasteDemo } from "./paste-demo";

/**
 * `/` for somebody signed out. The page is laid out as a Memorize page (a
 * cover, an icon, a title, then blocks) with its page tree beside it as the
 * navigation. It only describes what is built: the unticked to-do is the
 * one thing still coming.
 *
 * A signed-in visitor never sees it: the inline script marks <html> before
 * first paint when a session token is stored, the stylesheet hides the page,
 * and <RootRedirect> sends them into the app.
 */
export function Landing({ name, storagePrefix }: { name: string; storagePrefix: string }) {
  const tokenKey = JSON.stringify(`${storagePrefix}.token`).replace(/</g, "\\u003c");
  const sections = [
    { id: "write", label: "Write anything", icon: PenLine },
    { id: "diagrams", label: "Paste a diagram", icon: GitFork },
    { id: "ai", label: "Work with your AI", icon: Bot },
    { id: "team", label: "Bring your team", icon: Users },
    { id: "start", label: "Start a page", icon: Sparkles },
  ];

  return (
    <>
      <script
        dangerouslySetInnerHTML={{
          __html: `try{if(localStorage.getItem(${tokenKey}))document.documentElement.setAttribute("data-mz-session","")}catch(e){}`,
        }}
      />
      <div className="mz mz-landing">
        <header className="mz-top">
          <BrandLockup name={name} />
          <nav className="mz-top-actions" aria-label="Account">
            <Link href={LOGIN_PATH} className="mz-top-link">
              Log in
            </Link>
            <Link href={SIGNUP_PATH} className="mz-btn mz-btn-primary mz-btn-small">
              Sign up
            </Link>
          </nav>
        </header>

        <div className="mz-shell">
          <aside className="mz-tree" aria-label="On this page">
            <div className="mz-tree-root">
              <KeeperMark size={16} />
              {name}
            </div>
            <ul>
              {sections.map(({ id, label, icon: Icon }) => (
                <li key={id}>
                  <a href={`#${id}`}>
                    <Icon size={15} aria-hidden />
                    {label}
                  </a>
                </li>
              ))}
            </ul>
            <p className="mz-tree-note">This page is laid out the way a page in {name} looks.</p>
          </aside>

          <main className="mz-page">
            <div className="mz-cover">
              <CoverArt />
            </div>
            <div className="mz-icon" aria-hidden>
              <KeeperMark size={44} />
            </div>

            <h1 className="mz-title">Pages for what your team needs to remember.</h1>
            <p className="mz-lede">
              {name} is a workspace of pages inside pages, for notes, docs, files and diagrams.{" "}
              <strong>Your team writes in it, and your AI reads and writes the same pages.</strong>
            </p>

            <div className="mz-callout">
              <p>Sign up with just your email. There&apos;s no password: we send you a six-digit code.</p>
              <div className="mz-callout-actions">
                <Link href={SIGNUP_PATH} className="mz-btn mz-btn-primary">
                  Create your account
                </Link>
                <Link href={LOGIN_PATH} className="mz-btn mz-btn-ghost">
                  Log in
                </Link>
              </div>
            </div>

            <section id="write" className="mz-section" aria-labelledby="write-h">
              <h2 id="write-h">Write anything, and nest it where it belongs.</h2>
              <p>
                A page is a column of blocks you rearrange by dragging. Any page can hold more pages, so a
                project, its decisions and its runbooks live together.
              </p>
              <ul className="mz-todos">
                <Todo done>
                  <b>Pages inside pages</b>, as deep as you need, with a tree in the sidebar
                </Todo>
                <Todo done>
                  <b>Headings, lists, to-dos, quotes, callouts and code</b>, all from the / menu
                </Todo>
                <Todo done>
                  <b>Images, video and files</b> dropped straight onto the page
                </Todo>
                <Todo done>
                  <b>Bookmarks</b> that show the title and preview of a link
                </Todo>
                <Todo done>
                  <b>Covers and icons</b>, favourites, recent pages and a trash you can restore from
                </Todo>
                <Todo done>
                  <b>Jump to any page</b> by its title with ⌘K
                </Todo>
                <Todo done={false}>
                  <b>Databases</b>: tables and boards of pages. They&apos;re next.
                </Todo>
              </ul>
            </section>

            <section id="diagrams" className="mz-section" aria-labelledby="diagrams-h">
              <h2 id="diagrams-h">Paste Mermaid. Get a diagram.</h2>
              <p>
                Copy a mermaid block from your docs, a README or a chat with your AI, and paste it onto a page.
                It draws itself in light or dark, and stays text you can edit.
              </p>
              <PasteDemo />
            </section>

            <section id="ai" className="mz-section" aria-labelledby="ai-h">
              <h2 id="ai-h">Your AI works on the same pages you do.</h2>
              <p>
                Connect Claude or any MCP client to a workspace. It can search your pages, read them and write
                new ones, with read or edit access that you choose and can revoke.
              </p>
              <div className="mz-chat">
                <div className="mz-say mz-say-you">Write up today&apos;s standup under Engineering.</div>
                <ul className="mz-steps" aria-label="What the AI did">
                  <li>
                    <Check size={15} aria-hidden /> Searched for <b>Engineering</b>
                  </li>
                  <li>
                    <Check size={15} aria-hidden /> Created <b>Standup, 12 December</b>
                  </li>
                  <li>
                    <Check size={15} aria-hidden /> Added the notes and three to-dos
                  </li>
                </ul>
                <div className="mz-say mz-say-ai">
                  Done. <span className="mz-mark">Standup, 12 December</span> is under Engineering, with the
                  three follow-ups as to-dos.
                </div>
              </div>
              <p className="mz-aside">To connect a client, open Settings and choose Agents.</p>
            </section>

            <section id="team" className="mz-section" aria-labelledby="team-h">
              <h2 id="team-h">Bring your team.</h2>
              <p>
                Invite people to a workspace by email. Each person gets a role, and you can change it or remove
                them at any time.
              </p>
              <table className="mz-table">
                <tbody>
                  <tr>
                    <th scope="row">Owner</th>
                    <td>Everything, including making other owners.</td>
                  </tr>
                  <tr>
                    <th scope="row">Admin</th>
                    <td>Invites people, changes roles, renames the workspace and empties the trash.</td>
                  </tr>
                  <tr>
                    <th scope="row">Member</th>
                    <td>Writes, moves and organises pages.</td>
                  </tr>
                  <tr>
                    <th scope="row">Viewer</th>
                    <td>Reads every page and changes none.</td>
                  </tr>
                </tbody>
              </table>
            </section>

            <section id="start" className="mz-section mz-end" aria-labelledby="start-h">
              <h2 id="start-h">Start a page.</h2>
              <p>It takes an email address and a six-digit code.</p>
              <Link href={SIGNUP_PATH} className="mz-btn mz-btn-primary">
                Create your account
              </Link>
            </section>

            <footer className="mz-foot">
              <span>
                <FileText size={14} aria-hidden style={{ display: "inline", verticalAlign: "-2px" }} /> {name}{" "}
                {new Date().getFullYear()}
              </span>
              <nav aria-label="Footer">
                <Link href={LOGIN_PATH}>Log in</Link>
                <Link href={SIGNUP_PATH}>Sign up</Link>
              </nav>
            </footer>
          </main>
        </div>
      </div>
    </>
  );
}

function Todo({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <li data-done={done ? "true" : "false"}>
      <span className="mz-check" aria-hidden>
        {done ? <Check size={15} strokeWidth={3} /> : null}
      </span>
      <span>
        <span className="sr-only">{done ? "Available: " : "Coming: "}</span>
        {children}
      </span>
    </li>
  );
}
