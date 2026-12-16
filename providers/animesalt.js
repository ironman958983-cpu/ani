"use strict";

const cheerio = require("cheerio-without-node-native");

const SITE_URL = "https://animesalt.cx";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getMetadata(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const endpoint = isSeries ? "tv" : "movie";

  try {
    const res = await fetchWithTimeout(`https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=439c478a771f35c05022f9feabcca01c`);
    if (res.ok) {
      const data = await res.json();
      const title = data.name || data.title;
      if (title) {
        return { title, allTitles: [title, data.original_name, data.original_title].filter(Boolean) };
      }
    }
  } catch (e) {}

  try {
    const searchUrl = `https://search.brave.com/search?q=${encodeURIComponent(`site:themoviedb.org/${endpoint}/${tmdbId}`)}`;
    const res = await fetchWithTimeout(searchUrl, { headers: { "User-Agent": USER_AGENT } });
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      const match = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      const heading = $(".snippet-title").first().text().trim() || (match ? match[1] : "");
      if (heading && !heading.toLowerCase().includes("brave search")) {
        const cleanTitle = heading
          .replace(/\s*\((?:TV Series|Movie|TV Mini Series)?\s*\d{4}.*$/i, "")
          .replace(/\s*—\s*The Movie Database.*$/i, "")
          .trim();
        if (cleanTitle) return { title: cleanTitle, allTitles: [cleanTitle] };
      }
    }
  } catch (e) {}

  try {
    const searchWd = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P4983=${tmdbId}&format=json`;
    const sRes = await fetchWithTimeout(searchWd);
    if (sRes.ok) {
      const sJson = await sRes.json();
      const qid = sJson?.query?.search?.[0]?.title;
      if (qid) {
        const eRes = await fetchWithTimeout(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=labels|aliases&languages=en&format=json`);
        if (eRes.ok) {
          const eJson = await eRes.json();
          const entity = eJson?.entities?.[qid];
          const label = entity?.labels?.en?.value || "";
          const aliases = (entity?.aliases?.en || []).map((a) => a.value);
          const titles = [label, ...aliases].filter(Boolean);
          if (titles.length > 0) return { title: titles[0], allTitles: titles };
        }
      }
    }
  } catch (e) {}

  return null;
}

async function tryFetchPage(url) {
  try {
    const res = await fetchWithTimeout(url, {
      headers: { "User-Agent": USER_AGENT, "Referer": `${SITE_URL}/` }
    }, 7000);
    if (res.ok) {
      const html = await res.text();
      if (html.includes("<iframe")) return html;
    }
  } catch (e) {}
  return null;
}

async function findContentHtml(titles, isSeries, season, episode) {
  const s = season ? Number(season) : 1;
  const e = episode ? Number(episode) : 1;
  const candidateUrls = new Set();

  for (const t of titles) {
    const slug = slugify(t);
    if (!slug) continue;
    if (isSeries) {
      candidateUrls.add(`${SITE_URL}/episode/${slug}-${s}x${e}/`);
    } else {
      candidateUrls.add(`${SITE_URL}/movies/${slug}/`);
    }
  }

  for (const url of candidateUrls) {
    const html = await tryFetchPage(url);
    if (html) return html;
  }

  // Fallback: Search AnimeSalt and test top 5 matches
  for (const t of titles) {
    try {
      const searchRes = await fetchWithTimeout(`${SITE_URL}/?s=${encodeURIComponent(t)}`, {
        headers: { "User-Agent": USER_AGENT, "Referer": `${SITE_URL}/` }
      }, 7000);
      if (!searchRes.ok) continue;
      const searchHtml = await searchRes.text();

      const pattern = isSeries
        ? /href="(https:\/\/animesalt\.cx\/(?:series|anime)\/([^/"']+)\/?)"/gi
        : /href="(https:\/\/animesalt\.cx\/movies\/([^/"']+)\/?)"/gi;

      const seenSlugs = new Set();
      let match;
      while ((match = pattern.exec(searchHtml)) !== null && seenSlugs.size < 5) {
        const foundUrl = match[1];
        const foundSlug = match[2];
        if (seenSlugs.has(foundSlug)) continue;
        seenSlugs.add(foundSlug);

        const targetUrl = isSeries
          ? `${SITE_URL}/episode/${foundSlug}-${s}x${e}/`
          : foundUrl;

        const html = await tryFetchPage(targetUrl);
        if (html) return html;
      }
    } catch (err) {}
  }

  return null;
}

async function resolveVplayerIframe(iframeUrl, metaTitle, labelTag) {
  try {
    const parsed = new URL(iframeUrl);
    const vidMatch = parsed.pathname.match(/\/video\/([a-zA-Z0-9]+)/);
    if (!vidMatch) return null;

    const vid = vidMatch[1];
    const apiUrl = `${parsed.origin}/player/index.php?data=${vid}&do=getVideo`;

    const res = await fetchWithTimeout(apiUrl, {
      method: "POST",
      headers: {
        "User-Agent": USER_AGENT,
        "Referer": iframeUrl,
        "Origin": parsed.origin,
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
      },
      body: `hash=${vid}&r=${encodeURIComponent(`${SITE_URL}/`)}`
    }, 8000);

    if (!res.ok) return null;
    const data = await res.json();
    const streamUrl = data?.videoSource || data?.securedLink;
    if (!streamUrl || !streamUrl.includes(".m3u8")) return null;

    return {
      name: "AnimeSalt - Multi-Audio",
      title: `${metaTitle} ${labelTag} [Hindi • Eng • Jap]`,
      url: streamUrl,
      quality: "1080p",
      headers: {
        "Referer": iframeUrl,
        "Origin": parsed.origin,
        "User-Agent": USER_AGENT
      },
      behaviorHints: {
        bingeGroup: "animesalt-vplayer"
      }
    };
  } catch (e) {
    return null;
  }
}

async function getStreams(tmdbId, type, season, episode) {
  try {
    const meta = await getMetadata(tmdbId, type);
    if (!meta || !meta.title) return [];

    const isSeries = type === "series" || type === "tv";
    const s = season ? Number(season) : 1;
    const e = episode ? Number(episode) : 1;
    const labelTag = isSeries ? `S${s}E${e}` : "(Movie)";

    const pageHtml = await findContentHtml(meta.allTitles, isSeries, s, e);
    if (!pageHtml) return [];

    const iframeRegex = /<iframe[^>]+src=["']([^"']+)["']/gi;
    const iframes = new Set();
    let m;
    while ((m = iframeRegex.exec(pageHtml)) !== null) {
      let src = m[1].trim();
      if (src.startsWith("//")) src = "https:" + src;
      if (src.includes("/video/")) iframes.add(src);
    }

    if (iframes.size === 0) return [];

    const results = await Promise.all(
      [...iframes].map((url) => resolveVplayerIframe(url, meta.title, labelTag))
    );

    return results.filter(Boolean);
  } catch (err) {
    return [];
  }
}

module.exports = { getStreams };
