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

// 1. Check multiple block-proof ways to turn TMDB ID -> Anime Title
async function getMetadata(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const endpoint = isSeries ? "tv" : "movie";
  const logs = [];

  // Source 1: TMDB API (with Nuvio/TMDB public Bearer token + API key)
  try {
    const res = await fetch(`https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=439c478a771f35c05022f9feabcca01c`);
    logs.push(`TMDB:${res.status}`);
    if (res.ok) {
      const data = await res.json();
      const title = data.name || data.title;
      if (title) {
        const s1 = (data.seasons || []).find((s) => s.season_number === 1);
        return { title, allTitles: [title, data.original_name].filter(Boolean), s1Count: s1 ? s1.episode_count : 25, logs };
      }
    }
  } catch (e) {
    logs.push(`TMDB:ERR`);
  }

  // Source 2: Jikan / AniList via Bing/Yahoo/Brave Search (since DDG & TMDB are blocked on ISP)
  try {
    const searchUrl = `https://search.brave.com/search?q=${encodeURIComponent(`site:themoviedb.org/${endpoint}/${tmdbId}`)}`;
    const res = await fetch(searchUrl, { headers: { "User-Agent": USER_AGENT } });
    logs.push(`Brave:${res.status}`);
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      const rawTitle = $("title").text() + " " + $(".title").first().text();
      const match = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      const heading = $(".snippet-title").first().text().trim() || (match ? match[1] : "");
      if (heading && !heading.toLowerCase().includes("brave search")) {
        const cleanTitle = heading
          .replace(/\s*\((?:TV Series|Movie|TV Mini Series)?\s*\d{4}.*$/i, "")
          .replace(/\s*—\s*The Movie Database.*$/i, "")
          .trim();
        if (cleanTitle) {
          return { title: cleanTitle, allTitles: [cleanTitle], s1Count: 25, logs };
        }
      }
    }
  } catch (e) {
    logs.push(`Brave:ERR`);
  }

  // Source 3: Wikidata P4983
  try {
    const searchWd = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P4983=${tmdbId}&format=json`;
    const sRes = await fetch(searchWd);
    logs.push(`WD:${sRes.status}`);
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
            return { title: titles[0], allTitles: titles, s1Count: 25, logs };
          }
        }
      }
    }
  } catch (e) {
    logs.push(`WD:ERR`);
  }

  return { title: null, logs };
}

async function fetchHtml(url) {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": BASE_URL + "/"
      }
    });
    if (!res.ok) return null;
    return await res.text();
  } catch (e) {
    return null;
  }
}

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

  return null;
}

async function getStreams(tmdbId, type, season, episode) {
  try {
    const meta = await getMetadata(tmdbId, type);

    // Agar metadata fail hua toh exact reason Nuvio card par dikhayein
    if (!meta || !meta.title) {
      return [{
        name: `MetaFail (${tmdbId}) -> ${(meta?.logs || []).join(" | ")}`,
        title: "Metadata lookup status",
        url: "https://dl.aniabyss.xyz/stream/test"
      }];
    }

    const baseSlug = slugify(meta.title);
    let targetSeason = season ? Number(season) : 1;
    let targetEp = episode ? Number(episode) : 1;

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

    const pageHtml = await findAnimePage(meta.allTitles, targetSeason);
    if (!pageHtml) {
      return [{
        name: `Title="${meta.title}" | Page not found on AniAbyss`,
        title: meta.title,
        url: "https://dl.aniabyss.xyz/stream/test"
      }];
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

    if (streams.length > 0) return streams;

    return [{
      name: `Title="${meta.title}" | S${targetSeason}E${targetEp} not found`,
      title: meta.title,
      url: "https://dl.aniabyss.xyz/stream/test"
    }];
  } catch (err) {
    return [{
      name: `Error: ${err.message}`,
      title: "Runtime Error",
      url: "https://dl.aniabyss.xyz/stream/test"
    }];
  }
}

module.exports = { getStreams };
