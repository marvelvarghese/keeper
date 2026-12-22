// keeper-sharing KS-10 (design §4): a published page. No sidebar, no sign-up
// banner: a 44px top bar with the page's icon, title and its breadcrumb within
// the published tree; the content column as on any page; sub-pages as links.
// A server component: the text is in the first HTML a crawler reads.

import Link from "next/link";
import type { PublicPageResponse } from "@saas/contracts/pages";
import { parseCover } from "@/lib/covers";
import { publicHref } from "@/lib/public-page";

export function PublicPage({ data }: { data: PublicPageResponse }) {
  const rootId = data.breadcrumb[0]?.id ?? data.page.id;
  const cover = parseCover(data.page.cover);
  const title = data.page.title || "Untitled";
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-10 flex h-11 items-center gap-1 border-b border-border bg-background/95 px-3 text-[14px] backdrop-blur">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-muted-foreground">
          {data.breadcrumb.map((crumb) => (
            <span key={crumb.id} className="flex min-w-0 items-center gap-1">
              <Link href={publicHref(data.slug, crumb.id, rootId)} className="truncate rounded-sm px-1 hover:bg-hover hover:text-foreground">
                {crumb.icon ? <span aria-hidden>{crumb.icon} </span> : null}
                {crumb.title || "Untitled"}
              </Link>
              <span aria-hidden>/</span>
            </span>
          ))}
          <span className="truncate px-1 text-foreground" aria-current="page">
            {data.page.icon ? <span aria-hidden>{data.page.icon} </span> : null}
            {title}
          </span>
        </nav>
      </header>
      {cover.kind === "preset" ? <div aria-hidden className="h-40 w-full" style={{ background: cover.spec.light }} /> : null}
      <main className="mx-auto w-full max-w-[720px] px-6 pb-24 pt-12">
        {data.page.icon ? <div className="mb-2 text-[52px] leading-none" aria-hidden>{data.page.icon}</div> : null}
        <h1 className="mb-6 text-[32px] font-semibold leading-tight tracking-tight">{title}</h1>
        {/* Built by blocksToHtml on the server: every text and attribute escaped, links http(s)/mailto only. */}
        <article
          className="public-page-content space-y-3 text-[16px] leading-relaxed [&_a]:underline [&_a]:underline-offset-2 [&_aside]:rounded-md [&_aside]:bg-muted [&_aside]:p-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_figcaption]:text-[13px] [&_figcaption]:text-muted-foreground [&_h2]:mt-6 [&_h2]:text-[24px] [&_h2]:font-semibold [&_h3]:mt-5 [&_h3]:text-[20px] [&_h3]:font-semibold [&_h4]:mt-4 [&_h4]:text-[17px] [&_h4]:font-semibold [&_hr]:border-border [&_img]:max-w-full [&_img]:rounded-md [&_ol]:list-decimal [&_ol]:pl-6 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:p-2 [&_th]:border [&_th]:border-border [&_th]:p-2 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-6"
          dangerouslySetInnerHTML={{ __html: data.html }}
        />
        {data.children.length > 0 ? (
          <section aria-label="Pages" className="mt-10 border-t border-border pt-4">
            <ul className="space-y-1">
              {data.children.map((child) => (
                <li key={child.id}>
                  <Link href={publicHref(data.slug, child.id, rootId)} className="flex items-center gap-2 rounded-sm px-1 py-1 text-[15px] hover:bg-hover">
                    <span aria-hidden className="w-5 text-center">{child.icon ?? "📄"}</span>
                    <span className="underline-offset-2 hover:underline">{child.title || "Untitled"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
