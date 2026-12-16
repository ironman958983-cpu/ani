"use strict";

const cheerio = require("cheerio-without-node-native");

const BASE_URL = "https://aniabyss.xyz";
const TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function getTmdbDetails(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const endpoint = isSeries ? "tv" : "movie";
  const url = `https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=${TMDB_API_KEY}`;
  try {
    const res = await fetch(url);
    const data = await res.json();
    return {
      title: data.name || data.title || "",
      originalTitle: data.original_name || data.original_title || ""
    };
  } catch (e) {
    return null;
  }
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

// Direct slug + AniAbyss search fallback se anime page dhoondhna
async function findAnimePage(title, season) {
  const baseSlug = slugify(title);
  const candidateUrls = [];

  if (season && Number(season) > 1) {
    candidateUrls.push(`${BASE_URL}/anime/${baseSlug}-season-${season}`);
    candidateUrls.push(`${BASE_URL}/anime/${baseSlug}-${season}`);
  }
  candidateUrls.push(`${BASE_URL}/anime/${baseSlug}`);

  for (const url of candidateUrls) {
    const html = await fetchHtml(url);
    if (html && html.includes("dl.aniabyss.xyz/watch/")) {
      return { url, html };
    }
  }

  // Fallback: Search endpoints check karein
  const searchUrls = [
    `${BASE_URL}/browse?search=${encodeURIComponent(title)}`,
    `${BASE_URL}/search?q=${encodeURIComponent(title)}`,
    `${BASE_URL}/?s=${encodeURIComponent(title)}`
  ];

  for (const sUrl of searchUrls) {
    const sHtml = await fetchHtml(sUrl);
    if (!sHtml) continue;
    const $ = cheerio.load(sHtml);
    const links = [];

    $('a[href*="/anime/"]').each((_, el) => {
      const href = $(el).attr("href");
      if (href) {
        const full = href.startsWith("http") ? href : `${BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
        if (!links.includes(full)) links.push(full);
      }
    });

    if (links.length > 0) {
      const seasonLink = season && Number(season) > 1
        ? links.find((l) => l.includes(`season-${season}`) || l.endsWith(`-${season}`))
        : null;
      const targetUrl = seasonLink || links[0];
      const pageHtml = await fetchHtml(targetUrl);
      if (pageHtml && pageHtml.includes("dl.aniabyss.xyz/watch/")) {
        return { url: targetUrl, html: pageHtml };
      }
    }
  }

  return null;
}

async function getStreams(tmdbId, type, season, episode) {
  try {
    const meta = await getTmdbDetails(tmdbId, type);
    if (!meta || !meta.title) return [];

    const baseSlug = slugify(meta.title);
    let targetSeason = season ? Number(season) : 1;
    let targetEp = episode ? Number(episode) : 1;

    // TMDB absolute episode offset handling (e.g., Blue Box S1 E26 -> Season 2 Ep 1)
    if (targetSeason === 1 && targetEp > 25) {
      const s2Html = await fetchHtml(`${BASE_URL}/anime/${baseSlug}-season-2`);
      if (s2Html && s2Html.includes("dl.aniabyss.xyz/watch/")) {
        targetSeason = 2;
        targetEp = targetEp - 25;
      }
    }

    console.log(`[AniAbyss] Searching: ${meta.title} | S${targetSeason}E${targetEp}`);
    const pageData = await findAnimePage(meta.title, targetSeason);
    if (!pageData || !pageData.html) {
      console.log(`[AniAbyss] Page nahi mila for ${meta.title}`);
      return [];
    }

    const $ = cheerio.load(pageData.html);
    const streams = [];
    const seenIds = new Set();

    $('a[href*="dl.aniabyss.xyz/watch/"]').each((_, el) => {
      const watchUrl = $(el).attr("href");
      const idMatch = watchUrl && watchUrl.match(/\/watch\/([a-f0-9]+)/i);
      if (!idMatch) return;

      const fileId = idMatch[1];
      if (seenIds.has(fileId)) return;

      const cardContainer = $(el).closest("div.rounded-xl, div.border, li, article");
      const parentSection = cardContainer.parent().parent();
      const downloadHref = cardContainer.find('a[href*="/episode-"]').attr("href") || "";
      const blockText = (cardContainer.text() + " " + parentSection.text()).replace(/\s+/g, " ");

      let isTargetEpisode = false;
      const epHrefMatch = downloadHref.match(/\/episode-(\d+)\//i);
      if (epHrefMatch) {
        isTargetEpisode = Number(epHrefMatch[1]) === targetEp;
      } else {
        const epTextMatch = blockText.match(new RegExp(`(?:Episode|Ep)\\s*0?${targetEp}\\b`, "i"));
        isTargetEpisode = Boolean(epTextMatch);
      }

      if (!isTargetEpisode) return;
      seenIds.add(fileId);

      const qualityMatch = (downloadHref + " " + cardContainer.text()).match(/(2160p|4K|1080p|720p|480p)/i);
      const quality = qualityMatch ? qualityMatch[1].toUpperCase() : "1080P";
      const sizeMatch = cardContainer.text().match(/([\d.]+\s*[GM]i?B)/i);
      const sizeText = sizeMatch ? ` • ${sizeMatch[1]}` : "";

      streams.push({
        name: `AniAbyss - ${quality}`,
        title: `${meta.title} S${targetSeason}E${targetEp} [${quality}]${sizeText}`,
        url: `https://dl.aniabyss.xyz/stream/${fileId}`,
        quality: quality === "4K" ? "2160p" : quality.toLowerCase(),
        headers: {
          "Referer": watchUrl,
          "User-Agent": USER_AGENT
        },
        behaviorHints: {
          bingeGroup: `aniabyss-${quality.toLowerCase()}`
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
