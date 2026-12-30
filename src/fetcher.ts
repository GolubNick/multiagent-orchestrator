export function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s,;"'<>)]+/g) ?? [];
  return [...new Set(matches)];
}

export interface PageContent {
  url: string;
  text: string;
  rendered: boolean;
}

export interface FetchPageOptions {
  render?: boolean | "auto";
}

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
};

export async function fetchPage(
  url: string,
  maxChars = 20000,
  options: FetchPageOptions = {},
): Promise<PageContent> {
  const res = await fetch(url, {
    headers: BROWSER_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }

  const html = await res.text();
  let text = htmlToText(html);
  let rendered = false;

  const renderMode = options.render ?? "auto";
  const wantsRender = renderMode === true || (renderMode === "auto" && looksLikeSpa(html, text));

  if (wantsRender) {
    try {
      const renderedText = await renderPage(url);
      if (renderedText.length > text.length) {
        text = renderedText;
        rendered = true;
      }
    } catch {
      // Playwright or a browser is not available: keep the static HTML text.
    }
  }

  return {
    url,
    text: text.length > maxChars ? text.slice(0, maxChars) : text,
    rendered,
  };
}

function looksLikeSpa(html: string, text: string): boolean {
  if (text.length < 200) return true;
  const hasSpaRoot = /<(?:div|app-root)[^>]+id=["'](root|app|__next|__nuxt|svelte)["']/i.test(html);
  return hasSpaRoot && text.length < 1500;
}

async function renderPage(url: string): Promise<string> {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      userAgent: BROWSER_HEADERS["User-Agent"],
      locale: "ru-RU",
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);
    const html = await page.content();
    return htmlToText(html);
  } finally {
    await browser.close();
  }
}

export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const text = stripped
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/g, "'");
  return text.replace(/\s+/g, " ").trim();
}
