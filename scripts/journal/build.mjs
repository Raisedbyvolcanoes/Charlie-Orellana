// Raised by Volcanoes — Journal builder
//
// Turns the posts in content/journal/posts/*.json into pages:
//   journal/index.html          -> raisedbyvolcanoes.com/journal
//   journal/<slug>.html         -> raisedbyvolcanoes.com/journal/<slug>
// and keeps sitemap.xml in step.
//
// With --import it first reads the Mailchimp campaign archive feed and saves
// every campaign sent since `importSince` (content/journal/config.json) as a
// new post file. A GitHub Action runs this every day, so a newsletter sent
// from Mailchimp shows up in the Journal on its own.
//
// Usage (from the repo root):
//   node scripts/journal/build.mjs            build pages from the post files
//   node scripts/journal/build.mjs --import   import new campaigns, then build
//   node scripts/journal/build.mjs --import --feed-file sample.xml   (testing)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "node-html-parser";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CONTENT = path.join(ROOT, "content/journal");
const POSTS_DIR = path.join(CONTENT, "posts");
const OUT_DIR = path.join(ROOT, "journal");
const SITE = "https://www.raisedbyvolcanoes.com";
const LOGO = "/Raised%20By%20Volcanoes%20logo_white%20-%20Copy.png";

const args = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(path.join(CONTENT, "config.json"), "utf8"));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const esc = (s = "") =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const decode = (s = "") =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&#8217;/g, "’")
    .replace(/&lsquo;|&#8216;/g, "‘")
    .replace(/&ldquo;|&#8220;/g, "“")
    .replace(/&rdquo;|&#8221;/g, "”")
    .replace(/&mdash;|&#8212;/g, "—")
    .replace(/&ndash;|&#8211;/g, "–")
    .replace(/&hellip;|&#8230;/g, "…")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

const slugify = (s) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70) || "post";

const longDate = (iso) =>
  new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

const textOf = (html) =>
  decode(parse(html).textContent).replace(/\s+/g, " ").trim();

const excerptOf = (html, max = 190) => {
  const first = parse(html).querySelectorAll("p").map((p) => decode(p.textContent).trim()).find((t) => t.length > 40);
  const t = (first || textOf(html)).replace(/\s+/g, " ");
  return t.length > max ? t.slice(0, max).replace(/\s+\S*$/, "") + "…" : t;
};

const readPosts = () =>
  fs.existsSync(POSTS_DIR)
    ? fs
        .readdirSync(POSTS_DIR)
        .filter((f) => f.endsWith(".json"))
        .map((f) => JSON.parse(fs.readFileSync(path.join(POSTS_DIR, f), "utf8")))
        .filter((p) => !p.hidden)
        .sort((a, b) => (a.date < b.date ? 1 : -1))
    : [];

// ---------------------------------------------------------------------------
// Mailchimp import
// ---------------------------------------------------------------------------

// Lines that belong to the email's frame, not the story.
const STOP_AT = /unsubscribe|update your preferences|why did i get this|you are receiving this|you received this|our mailing address|add us to your address book|this email was sent to/i;
const DROP_BLOCK = /view this email in your browser|view in browser|^\s*(copyright\s*)?©/i;
const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "BLOCKQUOTE", "IMG"]);
const INLINE_OK = new Set(["A", "STRONG", "B", "EM", "I", "BR", "SPAN", "U"]);

function cleanInline(node) {
  // Keeps text plus a few inline tags; drops every style and class.
  if (node.nodeType === 3) return esc(decode(node.rawText)).replace(/\*\|[^|]*\|\*/g, "");
  if (node.nodeType !== 1) return "";
  const tag = node.tagName;
  const inner = node.childNodes.map(cleanInline).join("");
  if (!INLINE_OK.has(tag) && tag !== "LI") return inner;
  switch (tag) {
    case "A": {
      const href = node.getAttribute("href") || "";
      if (!/^https?:|^mailto:/.test(href) || /\*\|/.test(href)) return inner;
      return `<a href="${esc(href)}">${inner}</a>`;
    }
    case "B":
    case "STRONG":
      return inner.trim() ? `<strong>${inner}</strong>` : inner;
    case "I":
    case "EM":
      return inner.trim() ? `<em>${inner}</em>` : inner;
    case "BR":
      return "<br />";
    case "LI":
      return `<li>${inner}</li>`;
    default:
      return inner;
  }
}

function keepImage(img) {
  const src = img.getAttribute("src") || "";
  const alt = img.getAttribute("alt") || "";
  const w = parseInt(img.getAttribute("width") || "0", 10);
  if (!/^https?:/.test(src)) return null;
  if (/cdn-images\.mailchimp\.com|\/social|icon|badge|spacer|tracking|open\.php/i.test(src)) return null;
  if (/logo/i.test(src + " " + alt)) return null;
  if (w && w < 120) return null;
  return { src, alt };
}

function campaignToHtml(raw, title) {
  const root = parse(raw);
  root.querySelectorAll("style, script, head, title, meta").forEach((n) => n.remove());
  const blocks = [];
  let stopped = false;
  let sawHeading = false;

  const walk = (node) => {
    if (stopped || node.nodeType !== 1) return;
    const tag = node.tagName;
    const cls = node.getAttribute?.("class") || "";

    // Mailchimp buttons: a link styled as a button, often outside any <p>.
    if (tag === "A" && /button/i.test(cls)) {
      const href = node.getAttribute("href") || "";
      const label = decode(node.textContent).replace(/\s+/g, " ").trim();
      if (label && /^https?:/.test(href)) {
        blocks.push(`<p class="journal-cta"><a class="video-feature-cta" href="${esc(href)}">${esc(label)}</a></p>`);
      }
      return;
    }

    if (BLOCK_TAGS.has(tag)) {
      const text = decode(node.textContent).replace(/\s+/g, " ").trim();
      if (text && STOP_AT.test(text)) {
        stopped = true;
        return;
      }
      if (tag === "IMG") {
        const img = keepImage(node);
        if (img) blocks.push(`<figure><img src="${esc(img.src)}" alt="${esc(img.alt)}" loading="lazy" /></figure>`);
        return;
      }
      // A <p> holding only an image (common in emails): keep the image.
      const imgs = node.querySelectorAll("img");
      if (!text && imgs.length) {
        imgs.forEach(walk);
        return;
      }
      if (!text || DROP_BLOCK.test(text)) return;
      if (/^H[1-6]$/.test(tag)) {
        const level = tag === "H1" || tag === "H2" ? "h2" : "h3";
        const first = !sawHeading;
        sawHeading = true;
        if (first && text.toLowerCase() === title.toLowerCase()) return; // the title, repeated in the email
        blocks.push(`<${level}>${cleanInline(node).trim()}</${level}>`);
        return;
      }
      if (tag === "UL" || tag === "OL") {
        const items = node.querySelectorAll("li").map((li) => `<li>${li.childNodes.map(cleanInline).join("").trim()}</li>`);
        blocks.push(`<${tag.toLowerCase()}>${items.join("")}</${tag.toLowerCase()}>`);
        return;
      }
      if (tag === "BLOCKQUOTE") {
        blocks.push(`<blockquote><p>${cleanInline(node).trim()}</p></blockquote>`);
        return;
      }
      const html = cleanInline(node).trim();
      if (html) blocks.push(`<p>${html}</p>`);
      return;
    }
    node.childNodes.forEach(walk);
  };

  walk(root);

  // Drop duplicate neighbours (emails often repeat text for mobile/desktop).
  return blocks.filter((b, i) => b !== blocks[i - 1]).join("\n");
}

function parseFeed(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const get = (tag) => {
      const r = m[1].match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      if (!r) return "";
      return r[1].replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "").trim();
    };
    items.push({
      title: decode(get("title")),
      link: decode(get("link")),
      guid: decode(get("guid")) || decode(get("link")),
      pubDate: get("pubDate"),
      html: get("content:encoded") || get("description"),
    });
  }
  return items;
}

async function importCampaigns() {
  const fileArg = args.indexOf("--feed-file");
  const xml =
    fileArg > -1
      ? fs.readFileSync(path.resolve(args[fileArg + 1]), "utf8")
      : await (await fetch(config.feed, { headers: { "User-Agent": "rbv-journal" } })).text();

  const existing = readAllPostFiles();
  const known = new Set(existing.map((p) => p.source?.guid).filter(Boolean));
  const slugs = new Set(existing.map((p) => p.slug));
  let added = 0;

  for (const item of parseFeed(xml)) {
    if (!item.title || known.has(item.guid) || config.skip.includes(item.guid) || config.skip.includes(item.title)) continue;
    const date = new Date(item.pubDate || Date.now()).toISOString().slice(0, 10);
    if (config.importSince && date < config.importSince) continue;

    const body = campaignToHtml(item.html, item.title);
    if (!textOf(body)) continue;

    let slug = slugify(item.title);
    // A newsletter with the same title as a post written on the site replaces
    // that post (same address), so the Journal shows the newsletter itself.
    const manual = existing.find((p) => p.slug === slug && p.source?.type !== "mailchimp");
    if (manual) {
      fs.rmSync(path.join(POSTS_DIR, manual.__file));
      console.log(`Replaced the site post "${manual.title}" with the newsletter.`);
    } else if (slugs.has(slug)) slug = `${slug}-${date}`;
    slugs.add(slug);

    const coverImg = parse(body).querySelector("img");
    const cover = coverImg?.getAttribute("src") || "";
    const post = {
      slug,
      title: item.title,
      date,
      excerpt: excerptOf(body),
      cover,
      coverAlt: coverImg?.getAttribute("alt") || item.title,
      body,
      source: { type: "mailchimp", guid: item.guid, link: item.link },
    };
    fs.mkdirSync(POSTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(POSTS_DIR, `${date}-${slug}.json`), JSON.stringify(post, null, 2) + "\n");
    console.log(`Imported: ${item.title}`);
    added++;
  }
  console.log(added ? `${added} new post(s) imported.` : "No new campaigns.");
}

function readAllPostFiles() {
  return fs.existsSync(POSTS_DIR)
    ? fs
        .readdirSync(POSTS_DIR)
        .filter((f) => f.endsWith(".json"))
        .map((f) => ({ ...JSON.parse(fs.readFileSync(path.join(POSTS_DIR, f), "utf8")), __file: f }))
    : [];
}

// ---------------------------------------------------------------------------
// Page templates (same head, nav and footer as the rest of the site)
// ---------------------------------------------------------------------------

function head({ title, description, url, image, extra = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="canonical" href="${url}" />
<meta name="robots" content="index, follow" />
<meta name="theme-color" content="#0f0f0f" />

<meta property="og:type" content="${extra.includes("BlogPosting") ? "article" : "website"}" />
<meta property="og:site_name" content="Raised by Volcanoes" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${esc(image)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(description)}" />
<meta name="twitter:image" content="${esc(image)}" />

<link rel="icon" type="image/png" href="/light%20mode.png" media="(prefers-color-scheme: light)" />
<link rel="icon" type="image/png" href="${LOGO}" media="(prefers-color-scheme: dark)" />
<link rel="icon" type="image/png" href="${LOGO}" />
<link rel="apple-touch-icon" href="${LOGO}" />
<link rel="alternate" type="application/rss+xml" title="Raised by Volcanoes — Journal" href="/journal/feed.xml" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link
  href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,400;0,500;1,400&family=Jost:wght@300;400;500&display=swap"
  rel="stylesheet"
/>
<link rel="stylesheet" href="/css/style.css" />
${extra}
</head>
<body>
<nav class="nav">
  <button class="nav-toggle" aria-label="Toggle menu">
    <span></span><span></span><span></span>
  </button>
  <ul class="nav-links">
    <li><a href="/">Home</a></li>
    <li><a href="/portfolio">Portfolio</a></li>
    <li><a href="/contact">Contact</a></li>
    <li><a href="https://www.raisedbyvolcanoes.shop">Prints</a></li>
    <li><a href="/journal" class="is-active">Journal</a></li>
  </ul>
</nav>
`;
}

const FOOT = `
<footer class="footer">
  <img
    class="footer-mark"
    src="${LOGO}"
    alt="Raised by Volcanoes"
  />
  <div class="footer-center">
    <a class="footer-email" href="mailto:charlie@raisedbyvolcanoes.com">charlie@raisedbyvolcanoes.com</a>
    <span class="footer-note">&copy; ${new Date().getFullYear()} Charlie Orellana. All rights reserved.</span>
  </div>
  <ul class="footer-links">
    <li>
      <a href="https://www.instagram.com/raisedbyvolcanoes/" target="_blank" rel="noopener" aria-label="Instagram">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" stroke="none"/></svg>
      </a>
    </li>
    <li>
      <a href="https://www.youtube.com/@raisedbyvolcanoes" target="_blank" rel="noopener" aria-label="YouTube">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10.5 9.5l5 2.5-5 2.5z" fill="currentColor" stroke="none"/></svg>
      </a>
    </li>
  </ul>
</footer>

<script src="/js/main.js"></script>
<script defer src="/_vercel/insights/script.js"></script>
</body>
</html>
`;

const SUBSCRIBE_STRIP = `
  <aside class="journal-subscribe reveal">
    <p class="prints-label">The newsletter</p>
    <p class="journal-subscribe-text">Every Journal entry is also a letter. Get the next one in your inbox.</p>
    <a class="video-feature-cta" href="/subscribe">Subscribe</a>
  </aside>`;

const absImg = (src) => (!src ? `${SITE}/og-image.jpg` : /^https?:/.test(src) ? src : SITE + "/" + src.replace(/^\//, ""));
const localImg = (src) => (!src ? "/og-image.jpg" : /^https?:/.test(src) ? src : "/" + src.replace(/^\//, ""));

function renderIndex(posts) {
  const url = `${SITE}/journal`;
  const items = posts
    .map(
      (p, i) => `
  <article class="journal-entry reveal${i % 2 ? " is-flipped" : ""}">
    <a class="journal-entry-image" href="/journal/${p.slug}" tabindex="-1" aria-hidden="true">
      <img src="${esc(localImg(p.cover))}" alt="${esc(p.coverAlt || p.title)}" loading="${i ? "lazy" : "eager"}" />
    </a>
    <div class="journal-entry-text">
      <time class="prints-label" datetime="${p.date}">${longDate(p.date)}</time>
      <h2><a href="/journal/${p.slug}">${esc(p.title)}</a></h2>
      <p>${esc(p.excerpt)}</p>
      <a class="video-feature-cta" href="/journal/${p.slug}">Read</a>
    </div>
  </article>`
    )
    .join("\n");

  const empty = `<p class="journal-empty">The first entry is on its way.</p>`;
  const ld = `<script type="application/ld+json">
${JSON.stringify(
  {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: "Raised by Volcanoes — Journal",
    url,
    author: { "@type": "Person", name: "Charlie Orellana" },
    blogPost: posts.map((p) => ({
      "@type": "BlogPosting",
      headline: p.title,
      datePublished: p.date,
      url: `${url}/${p.slug}`,
    })),
  },
  null,
  2
)}
</script>`;

  return (
    head({
      title: "Journal — Raised by Volcanoes | Charlie Orellana",
      description:
        "News from Raised by Volcanoes: new films, photography, prints and stories from Guatemala by Charlie Orellana.",
      url,
      image: absImg(posts[0]?.cover),
      extra: ld,
    }) +
    `
<main class="journal">
  <header class="journal-header reveal">
    <h1>Journal</h1>
    <p>New films, photographs and the stories behind them.</p>
  </header>
${posts.length ? items : empty}
${SUBSCRIBE_STRIP}
</main>
` +
    FOOT
  );
}

function renderPost(p, newer, older) {
  const url = `${SITE}/journal/${p.slug}`;
  const ld = `<script type="application/ld+json">
${JSON.stringify(
  {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: p.title,
    datePublished: p.date,
    image: absImg(p.cover),
    url,
    author: { "@type": "Person", name: "Charlie Orellana", url: SITE + "/" },
    publisher: { "@type": "Organization", name: "Raised by Volcanoes" },
  },
  null,
  2
)}
</script>`;

  // The cover is shown at the top, so don't show it twice in the body.
  let body = p.body;
  if (p.cover) {
    const first = parse(body).querySelector("figure");
    if (first && first.querySelector("img")?.getAttribute("src") === p.cover) body = body.replace(first.toString(), "");
  }

  const pager = [
    older ? `<a class="journal-pager-link" href="/journal/${older.slug}"><span class="prints-label">Previous</span>${esc(older.title)}</a>` : "<span></span>",
    newer ? `<a class="journal-pager-link is-next" href="/journal/${newer.slug}"><span class="prints-label">Next</span>${esc(newer.title)}</a>` : "<span></span>",
  ].join("\n    ");

  return (
    head({
      title: `${p.title} — Journal | Raised by Volcanoes`,
      description: p.excerpt,
      url,
      image: absImg(p.cover),
      extra: ld,
    }) +
    `
<main class="journal journal-post">
  <article>
    <header class="journal-post-header reveal">
      <a class="journal-back" href="/journal">Journal</a>
      <time class="prints-label" datetime="${p.date}">${longDate(p.date)}</time>
      <h1>${esc(p.title)}</h1>
    </header>
    ${p.cover ? `<figure class="journal-post-cover reveal"><img src="${esc(localImg(p.cover))}" alt="${esc(p.coverAlt || p.title)}" /></figure>` : ""}
    <div class="journal-body reveal">
${body}
    </div>
  </article>
  <nav class="journal-pager" aria-label="More entries">
    ${pager}
  </nav>
${SUBSCRIBE_STRIP}
</main>
` +
    FOOT
  );
}

function renderFeed(posts) {
  const items = posts
    .map(
      (p) => `  <item>
    <title>${esc(p.title)}</title>
    <link>${SITE}/journal/${p.slug}</link>
    <guid>${SITE}/journal/${p.slug}</guid>
    <pubDate>${new Date(p.date + "T12:00:00Z").toUTCString()}</pubDate>
    <description>${esc(p.excerpt)}</description>
  </item>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>Raised by Volcanoes — Journal</title>
  <link>${SITE}/journal</link>
  <description>New films, photographs and the stories behind them, by Charlie Orellana.</description>
${items}
</channel>
</rss>
`;
}

function updateSitemap(posts) {
  const file = path.join(ROOT, "sitemap.xml");
  let xml = fs.readFileSync(file, "utf8");
  // Remove the Journal URLs from a previous build, then add the current ones.
  xml = xml.replace(/\s*<url>\s*<loc>https:\/\/www\.raisedbyvolcanoes\.com\/journal[^<]*<\/loc>[\s\S]*?<\/url>/g, "");
  const entry = (loc, lastmod, freq, prio) =>
    `\n  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${freq}</changefreq>\n    <priority>${prio}</priority>\n  </url>`;
  const today = posts[0]?.date || new Date().toISOString().slice(0, 10);
  const add =
    entry(`${SITE}/journal`, today, "weekly", "0.7") +
    posts.map((p) => entry(`${SITE}/journal/${p.slug}`, p.date, "yearly", "0.6")).join("");
  xml = xml.replace(/\s*<\/urlset>/, `${add}\n</urlset>`);
  fs.writeFileSync(file, xml);
}

function build() {
  const posts = readPosts();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // Remove pages of posts that no longer exist (or were hidden).
  const keep = new Set(posts.map((p) => `${p.slug}.html`).concat(["index.html", "feed.xml"]));
  for (const f of fs.readdirSync(OUT_DIR)) if (!keep.has(f)) fs.rmSync(path.join(OUT_DIR, f));

  fs.writeFileSync(path.join(OUT_DIR, "index.html"), renderIndex(posts));
  posts.forEach((p, i) => fs.writeFileSync(path.join(OUT_DIR, `${p.slug}.html`), renderPost(p, posts[i - 1], posts[i + 1])));
  fs.writeFileSync(path.join(OUT_DIR, "feed.xml"), renderFeed(posts));
  updateSitemap(posts);
  console.log(`Built the Journal: ${posts.length} post(s).`);
}

if (args.includes("--import")) await importCampaigns();
build();
