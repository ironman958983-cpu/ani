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

// 1. TMDB web page se direct title nikalna (bina blocked API ke)
async function getMetadata(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const endpoint = isSeries ? "tv" : "movie";

  try {
    const webUrl = `https://www.themoviedb.org/${endpoint}/${tmdbId}`;
    const res = await fetch(webUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9"
      }
    });
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      let title = $('meta[property="og:title"]').attr("content") || $("title").text();
      if (title) {
        title = title
          .replace(/\s*\((?:TV Series|Movie|TV Mini Series)?\s*\d{4}.*$/i, "")
          .replace(/\s*—\s*The Movie Database.*$/i, "")
          .trim();
        if (title) {
          return { title };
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

// 2. Direct slug + AniAbyss ke /search?q= se anime page dhoondhna
async function findAnimePage(title, season) {
  const baseSlug = slugify(title);
  const compactSlug = baseSlug.replace(/-/g, "");
  const targetSeason = season ? Number(season) : 1;

  // Pehle direct slug candidates try karein
  const directCandidates = [];
  if (targetSeason > 1) {
    directCandidates.push(`${BASE_URL}/anime/${baseSlug}-season-${targetSeason}`);
    directCandidates.push(`${BASE_URL}/anime/${compactSlug}-season-${targetSeason}`);
    directCandidates.push(`${BASE_URL}/anime/${baseSlug}-${targetSeason}`);
  }
  directCandidates.push(`${BASE_URL}/anime/${baseSlug}`);
  directCandidates.push(`${BASE_URL}/anime/${compactSlug}`);

  for (const url of directCandidates) {
    const html = await fetchHtml(url);
    if (html && html.includes("dl.aniabyss.xyz/watch/")) {
      return html;
    }
  }

  // Fallback: Official /search?q= endpoint use karein
  const searchUrl = `${BASE_URL}/search?q=${encodeURIComponent(title)}`;
  const searchHtml = await fetchHtml(searchUrl);
  if (searchHtml) {
    const $ = cheerio.load(searchHtml);
    const links = [];

    $('a[href*="/anime/"]').each((_, el) => {
      const href = $(el).attr("href");
      if (href) {
        const full = href.startsWith("http") ? href : `${BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
        if (!links.includes(full)) links.push(full);
      }
    });

    if (links.length > 0) {
      let chosenUrl = links[0];
      if (targetSeason > 1) {
        const seasonMatch = links.find(
          (l) => l.includes(`season-${targetSeason}`) || l.endsWith(`-${targetSeason}`)
        );
        if (seasonMatch) chosenUrl = seasonMatch;
      }

      const pageHtml = await fetchHtml(chosenUrl);
      if (pageHtml && pageHtml.includes("dl.aniabyss.xyz/watch/")) {
        return pageHtml;
      }
    }
  }

  return null;
}

// 3. Main function jo Nuvio call karta hai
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

    // Agar TMDB ne Season 2 episodes ko Season 1 mein joda hai (jaise Blue Box S1 E26 -> Season 2 Ep 1)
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
    const pageHtml = await findAnimePage(meta.title, targetSeason);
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
