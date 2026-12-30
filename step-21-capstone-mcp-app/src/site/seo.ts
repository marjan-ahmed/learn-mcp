import { escapeHtml } from "../auth/page-shell";
import { CONTACT_EMAIL, ICON_PATH, SITE_URL } from "../auth/layout";

// What a search engine or a chat app's link preview reads. The structured data
// repeats only what the page itself says.

export const SHARE_IMAGE = "/share.png";

export function seoHead(path: string, title: string, description: string, data: object[] = []): string {
  const url = `${SITE_URL}${path}`;
  const meta = (key: string, name: string, content: string) => `<meta ${key}="${name}" content="${escapeHtml(content)}">`;
  return [
    meta("name", "description", description),
    `<link rel="canonical" href="${url}">`,
    meta("property", "og:type", "website"),
    meta("property", "og:site_name", "Slate"),
    meta("property", "og:url", url),
    meta("property", "og:title", title),
    meta("property", "og:description", description),
    meta("property", "og:image", `${SITE_URL}${SHARE_IMAGE}`),
    meta("property", "og:image:width", "1200"),
    meta("property", "og:image:height", "630"),
    meta("property", "og:image:alt", "Slate. Learn it from your book. Then try it yourself"),
    meta("name", "twitter:card", "summary_large_image"),
    // "<" can't end the script early once it is written as \u003c.
    ...(data.length ? [`<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": data }).replace(/</g, "\\u003c")}</script>`] : []),
  ].join("\n");
}

export const plainText = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ");

export const faqData = (faq: readonly (readonly [string, string])[]) => ({ "@type": "FAQPage", mainEntity: faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: plainText(a) } })) });

export function homeData(description: string, faq: readonly (readonly [string, string])[]): object[] {
  const org = { "@id": `${SITE_URL}/#slate` };
  return [
    { "@type": "Organization", ...org, name: "Slate", url: `${SITE_URL}/`, logo: `${SITE_URL}${ICON_PATH}`, email: CONTACT_EMAIL },
    { "@type": "WebSite", name: "Slate", url: `${SITE_URL}/`, publisher: org },
    {
      "@type": "SoftwareApplication",
      name: "Slate",
      description,
      applicationCategory: "EducationalApplication",
      operatingSystem: "Any, inside Claude or ChatGPT",
      publisher: org,
      // Only Free. Add Monthly (Rs 499) when payments leave test mode.
      offers: [{ "@type": "Offer", name: "Free", price: "0", priceCurrency: "PKR" }],
    },
    faqData(faq),
  ];
}
