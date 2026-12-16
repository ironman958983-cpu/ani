"use strict";

const cheerio = require("cheerio-without-node-native");

const BASE_URL = "https://aniabyss.xyz";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// 1. Block-proof Metadata: DuckDuckGo TMDB Search -> TMDB API -> Wikidata
async function getMetadata(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const endpoint = isSeries ? "tv" : "movie";

  // Method A: DuckDuckGo HTML search for TMDB page title (bypasses ISP/403 blocks)
  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:themoviedb.org/${endpoint}/${tmdbId}`)}`;
    const res = await fetch(ddgUrl, { headers: { "User-Agent": USER_AGENT } });
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      const resultTitle = $(".result__a").first().text().trim();
      if (resultTitle) {
        const cleanTitle = resultTitle
          .replace(/\s*\((?:TV Series|Movie|TV Mini Series)?\s*\d{4}.*$/i, "")
          .replace(/\s*—\s*The Movie Database.*$/i, "")
          .replace(/\s*-\s*TMDB.*$/i, "")
          .trim();
        if (cleanTitle && cleanTitle.length > 1) {
          return { title: cleanTitle, allTitles: [cleanTitle] };
        }
      }
    }
  } catch (e) {}

  // Method B: Direct TMDB API fallback
  try {
    const res = await fetch(`https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=439c478a771f35c05022f9feabcca01c`);
    if (res.ok) {
      const data = await res.json();
      const title = data.name || data.title;
      if (title) {
        return { title, allTitles: [title, data.original_name].filter(Boolean) };
      }
    }
  } catch (e) {}

  // Method C: Wikidata P4983 fallback
  try {
    const searchWd = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P4983=${tmdbId}&format=json`;
    const sRes = await fetch(searchWd);
    if (sRes.ok) {
      const sJson = await sRes.json();
      const qid = sJson?.query?.search?.[0]?.title;
      if (qid) {
        const eRes = await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=labels|aliases&languages=en&format=json`);
        if (eRes.ok) {
          const eJson = await eRes.json();
          const entity = eJson?.entities?.[qid];
          const label = entity?.labels?.en?.value || "";
          const aliases = (entity?.aliases?.en || []).map((a) => a.value);
          const titles = [label, ...aliases].filter(Boolean);
          if (titles.length > 0) {
            return { title: titles[0], allTitles: titles };
          }
        }
      }
    }
  } catch (e) {}

  return null;
}

async function fetchHtml(url) {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Referer": BASE_URL + "/"
      }
    });
    if (!res.ok) return null;
    return await res.text();
  } catch (e) {
    return null;
  }
}

// 2. Direct Slug + Sitemap.xml se exact AniAbyss page nikalna
async function findAnimePage(titles, season) {
  const targetSeason = season ? Number(season) : 1;
  const candidateUrls = [];

  for (const title of titles) {
    const baseSlug = slugify(title);
    const compactSlug = baseSlug.replace(/-/g, "");
    if (!baseSlug) continue;

    if (targetSeason > 1) {
      candidateUrls.push(`${BASE_URL}/anime/${baseSlug}-season-${targetSeason}`);
      candidateUrls.push(`${BASE_URL}/anime/${compactSlug}-season-${targetSeason}`);
      candidateUrls.push(`${BASE_URL}/anime/${baseSlug}-${targetSeason}`);
    }
    candidateUrls.push(`${BASE_URL}/anime/${baseSlug}`);
    candidateUrls.push(`${BASE_URL}/anime/${compactSlug}`);
  }

  for (const url of [...new Set(candidateUrls)]) {
    const html = await fetchHtml(url);
    if (html && html.includes("dl.aniabyss.xyz/watch/")) {
      return html;
    }
  }

  // Sitemap fallback
  const sitemap = await fetchHtml(`${BASE_URL}/sitemap.xml`);
  if (sitemap) {
    const allSlugs = [...sitemap.matchAll(/https?:\/\/aniabyss\.xyz\/anime\/([a-z0-9-]+)/gi)].map((m) => m[0]);
    for (const title of titles) {
      const slug = slugify(title);
      if (!slug) continue;
      const seasonMatch = targetSeason > 1
        ? allSlugs.find((u) => u.includes(slug) && (u.includes(`season-${targetSeason}`) || u.endsWith(`-${targetSeason}`)))
        : null;
      const found = seasonMatch || allSlugs.find((u) => u.includes(slug));
      if (found) {
        const html = await fetchHtml(found);
        if (html && html.includes("dl.aniabyss.xyz/watch/")) {
          return html;
        }
      }
    }
  }

  return null;
}

// 3. Main Nuvio entry point
async function getStreams(tmdbId, type, season, episode) {
  try {
    const meta = await getMetadata(tmdbId, type);
    if (!meta || !meta.title) {
      console.log(`[AniAbyss] Metadata nahi mila for TMDB ID: ${tmdbId}`);
      return [];
    }

    const baseSlug = slugify(meta.title);
    let targetSeason = season ? Number(season) : 1;
    let targetEp = episode ? Number(episode) : 1;

    // Continuous Season 1 numbering adjustment (e.g., Blue Box S1 E26 -> Season 2 Ep 1)
    if (targetSeason === 1 && targetEp > 12) {
      const s1Html = await fetchHtml(`${BASE_URL}/anime/${baseSlug}`);
      if (s1Html) {
        const s1Episodes = [...s1Html.matchAll(/\/episode-(\d+)\//gi)].map((m) => Number(m[1]));
        const maxS1Ep = s1Episodes.length > 0 ? Math.max(...s1Episodes) : 0;

        if (maxS1Ep > 0 && targetEp > maxS1Ep) {
          const s2Html = await fetchHtml(`${BASE_URL}/anime/${baseSlug}-season-2`);
          if (s2Html && s2Html.includes("dl.aniabyss.xyz/watch/")) {
            targetSeason = 2;
            targetEp = targetEp - maxS1Ep;
          }
        }
      }
    }

    console.log(`[AniAbyss] Searching: ${meta.title} | S${targetSeason}E${targetEp}`);
    const pageHtml = await findAnimePage(meta.allTitles, targetSeason);
    if (!pageHtml) {
      console.log(`[AniAbyss] Page HTML nahi mila for ${meta.title}`);
      return [];
    }

    const $ = cheerio.load(pageHtml);
    const streams = [];
    const seenIds = new Set();

    $('a[href*="dl.aniabyss.xyz/watch/"]').each((_, el) => {
      const watchUrl = $(el).attr("href");
      const idMatch = watchUrl && watchUrl.match(/\/watch\/([a-f0-9]+)/i);
      if (!idMatch) return;

      const fileId = idMatch[1];
      if (seenIds.has(fileId)) return;

      const actionBox = $(el).parent();
      const rowBox = actionBox.parent();
      const dlHref = actionBox.find('a[href*="/episode-"]').attr("href") || "";

      const epMatch = dlHref.match(/\/episode-(\d+)\/([^/?#]+)/i);
      let epNum = epMatch ? Number(epMatch[1]) : null;
      let rawQuality = epMatch ? epMatch[2].toUpperCase() : "";

      if (epNum === null) {
        const fallbackEp = rowBox.parent().parent().text().match(/(?:Episode|Ep)\s*0?(\d+)/i);
        epNum = fallbackEp ? Number(fallbackEp[1]) : null;
      }

      if (epNum !== targetEp) return;
      seenIds.add(fileId);

      const rowText = rowBox.text();
      if (!rawQuality) {
        const qMatch = rowText.match(/(4K|2160p|1080p|720p|480p)/i);
        rawQuality = qMatch ? qMatch[1].toUpperCase() : "1080P";
      }
      const sizeMatch = rowText.match(/([\d.]+\s*[GM]i?B)/i);
      const sizeText = sizeMatch ? ` • ${sizeMatch[1]}` : "";

      streams.push({
        name: `AniAbyss - ${rawQuality}`,
        title: `${meta.title} S${targetSeason}E${targetEp} [${rawQuality}]${sizeText}`,
        url: `https://dl.aniabyss.xyz/stream/${fileId}`,
        quality: rawQuality === "4K" ? "2160p" : rawQuality.toLowerCase(),
        headers: {
          "Referer": watchUrl,
          "User-Agent": USER_AGENT
        },
        behaviorHints: {
          bingeGroup: `aniabyss-${rawQuality.toLowerCase()}`
        }
      });
    });

    console.log(`[AniAbyss] Found ${streams.length} streams`);
    return streams;
  } catch (err) {
    console.log("[AniAbyss] Error:", err.message);
    return [];
  }
}

module.exports = { getStreams };
