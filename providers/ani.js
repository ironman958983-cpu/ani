"use strict";

const cheerio = require("cheerio-without-node-native");

const BASE_URL = "https://aniabyss.xyz";
const TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// Helper 1: Title ko URL slug mein convert karna (e.g. "Blue Box" -> "blue-box")
function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Helper 2: TMDB ID se Title aur Alternative Titles fetch karna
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
    console.log("[AniAbyss] TMDB fetch error:", e.message);
    return null;
  }
}

// Helper 3: AniAbyss par search karke anime page ka URL dhundhna
async function findAnimePageUrl(title, season) {
  const baseSlug = slugify(title);
  const candidateUrls = [];

  // Season > 1 ke liye direct slug candidates (jaise /anime/blue-box-season-2)
  if (season && Number(season) > 1) {
    candidateUrls.push(`${BASE_URL}/anime/${baseSlug}-season-${season}`);
    candidateUrls.push(`${BASE_URL}/anime/${baseSlug}-${season}`);
  }
  candidateUrls.push(`${BASE_URL}/anime/${baseSlug}`);

  // Pehle direct slug URL check karein (fast path)
  for (const url of candidateUrls) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (res.ok) {
        const html = await res.text();
        if (html.includes("dl.aniabyss.xyz/watch/") || html.includes("/episode-")) {
          return { url, html };
        }
      }
    } catch (e) {}
  }

  // Fallback: Search endpoints try karein
  const searchEndpoints = [
    `${BASE_URL}/search?q=${encodeURIComponent(title)}`,
    `${BASE_URL}/?s=${encodeURIComponent(title)}`,
    `${BASE_URL}/browse?search=${encodeURIComponent(title)}`
  ];

  for (const searchUrl of searchEndpoints) {
    try {
      const res = await fetch(searchUrl, { headers: { "User-Agent": USER_AGENT } });
      if (!res.ok) continue;
      const html = await res.text();
      const $ = cheerio.load(html);

      const animeLinks = [];
      $('a[href*="/anime/"]').each((_, el) => {
        const href = $(el).attr("href");
        if (href) {
          const fullUrl = href.startsWith("http") ? href : `${BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
          animeLinks.push(fullUrl);
        }
      });

      if (animeLinks.length > 0) {
        // Agar season > 1 hai toh matching season link ko priority dein
        const seasonMatch = season && Number(season) > 1
          ? animeLinks.find((l) => l.includes(`season-${season}`) || l.endsWith(`-${season}`))
          : null;
        const chosenUrl = seasonMatch || animeLinks[0];
        const pageRes = await fetch(chosenUrl, { headers: { "User-Agent": USER_AGENT } });
        if (pageRes.ok) {
          return { url: chosenUrl, html: await pageRes.text() };
        }
      }
    } catch (e) {}
  }

  return null;
}

// Main Function: Nuvio isi function ko call karta hai
async function getStreams(tmdbId, type, season, episode) {
  try {
    const meta = await getTmdbDetails(tmdbId, type);
    if (!meta || !meta.title) return [];

    const targetEp = episode ? Number(episode) : 1;
    console.log(`[AniAbyss] Searching: ${meta.title} | S${season || 1}E${targetEp}`);

    const pageData = await findAnimePageUrl(meta.title, season);
    if (!pageData || !pageData.html) {
      console.log("[AniAbyss] Anime page nahi mila");
      return [];
    }

    const $ = cheerio.load(pageData.html);
    const streams = [];
    const seenIds = new Set();

    // Strategy A: HTML mein har dl.aniabyss.xyz/watch/<hash> link ke aas-paas episode number aur quality check karein
    $('a[href*="dl.aniabyss.xyz/watch/"]').each((_, el) => {
      const watchUrl = $(el).attr("href");
      const idMatch = watchUrl && watchUrl.match(/\/watch\/([a-f0-9]+)/i);
      if (!idMatch) return;

      const fileId = idMatch[1];
      if (seenIds.has(fileId)) return;

      // Is watch button ke parent container ka text aur sibling download link (/episode-X/1080p) check karein
      const cardContainer = $(el).closest("div.rounded-xl, div.border, li, article");
      const parentSection = cardContainer.parent().parent();
      const downloadHref = cardContainer.find('a[href*="/episode-"]').attr("href") || "";
      const blockText = (cardContainer.text() + " " + parentSection.text()).replace(/\s+/g, " ");

      // Episode number match check karein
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

      // Quality aur size extract karein
      const qualityMatch = (downloadHref + " " + cardContainer.text()).match(/(2160p|4K|1080p|720p|480p)/i);
      const quality = qualityMatch ? qualityMatch[1].toUpperCase() : "1080P";
      const sizeMatch = cardContainer.text().match(/([\d.]+\s*[GM]i?B)/i);
      const sizeText = sizeMatch ? ` • ${sizeMatch[1]}` : "";

      streams.push({
        name: `AniAbyss - ${quality}`,
        title: `${meta.title} - Episode ${targetEp} [${quality}]${sizeText}`,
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

    console.log(`[AniAbyss] Found ${streams.length} streams for Ep ${targetEp}`);
    return streams;
  } catch (err) {
    console.log("[AniAbyss] Error:", err.message);
    return [];
  }
}

module.exports = { getStreams };
