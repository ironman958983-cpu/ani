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

// Metadata fetcher: Cinemeta (fast, unblockable) + TMDB fallback
async function getMetadata(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const cinemetaType = isSeries ? "series" : "movie";

  // 1. Try Cinemeta first (works reliably without ISP blocks)
  try {
    const cmUrl = `https://v3-cinemeta.strem.io/meta/${cinemetaType}/tmdb:${tmdbId}.json`;
    const res = await fetch(cmUrl);
    if (res.ok) {
      const json = await res.json();
      if (json && json.meta && json.meta.name) {
        const s1Videos = (json.meta.videos || []).filter((v) => v.season === 1);
        return {
          title: json.meta.name,
          s1Count: s1Videos.length || 25
        };
      }
    }
  } catch (e) {}

  // 2. Fallback to TMDB API
  try {
    const endpoint = isSeries ? "tv" : "movie";
    const url = `https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=${TMDB_API_KEY}`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const s1 = (data.seasons || []).find((s) => s.season_number === 1);
      return {
        title: data.name || data.title || "",
        s1Count: s1 ? s1.episode_count : 25
      };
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
      return html;
    }
  }

  // Fallback: Search on AniAbyss
  const searchUrls = [
    `${BASE_URL}/browse?search=${encodeURIComponent(title)}`,
    `${BASE_URL}/search?q=${encodeURIComponent(title)}`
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
        return pageHtml;
      }
    }
  }

  return null;
}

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

    // Handle TMDB continuous Season 1 numbering (e.g. Blue Box S1 E26 -> Season 2 Ep 1)
    if (targetSeason === 1 && targetEp > meta.s1Count) {
      const s2Html = await fetchHtml(`${BASE_URL}/anime/${baseSlug}-season-2`);
      if (s2Html && s2Html.includes("dl.aniabyss.xyz/watch/")) {
        targetSeason = 2;
        targetEp = targetEp - meta.s1Count;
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

    // Har "Watch" link ke bagal wale "Download" link (/slug/episode-X/quality) se exact match karein
    $('a[href*="dl.aniabyss.xyz/watch/"]').each((_, el) => {
      const watchUrl = $(el).attr("href");
      const idMatch = watchUrl && watchUrl.match(/\/watch\/([a-f0-9]+)/i);
      if (!idMatch) return;

      const fileId = idMatch[1];
      if (seenIds.has(fileId)) return;

      // Sibling download button (<a href="/blue-box-season-2/episode-1/4k">)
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

      // Size aur quality label nikalna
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
