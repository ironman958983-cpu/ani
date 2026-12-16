"use strict";

const cheerio = require("cheerio-without-node-native");

const BASE_URL = "https://aniabyss.xyz";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const QUALITY_ORDER = {
  "4K": 1,
  "2160P": 1,
  "1080P": 2,
  "720P": 3,
  "480P": 4
};

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// 1. Metadata Resolver (TMDB API -> Brave Search -> Wikidata)
async function getMetadata(tmdbId, type) {
  const isSeries = type === "series" || type === "tv";
  const endpoint = isSeries ? "tv" : "movie";

  try {
    const res = await fetch(`https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=439c478a771f35c05022f9feabcca01c`);
    if (res.ok) {
      const data = await res.json();
      const title = data.name || data.title;
      if (title) {
        const s1 = (data.seasons || []).find((s) => s.season_number === 1);
        return { title, allTitles: [title, data.original_name].filter(Boolean), s1Count: s1 ? s1.episode_count : 25 };
      }
    }
  } catch (e) {}

  try {
    const searchUrl = `https://search.brave.com/search?q=${encodeURIComponent(`site:themoviedb.org/${endpoint}/${tmdbId}`)}`;
    const res = await fetch(searchUrl, { headers: { "User-Agent": USER_AGENT } });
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
        if (cleanTitle) {
          return { title: cleanTitle, allTitles: [cleanTitle], s1Count: 25 };
        }
      }
    }
  } catch (e) {}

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
            return { title: titles[0], allTitles: titles, s1Count: 25 };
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

// 3. Extract ALL 4 Qualities (4K, 1080p, 720p, 480p) from Next.js JSON payload
async function getStreams(tmdbId, type, season, episode) {
  try {
    const meta = await getMetadata(tmdbId, type);
    if (!meta || !meta.title) return [];

    const baseSlug = slugify(meta.title);
    let targetSeason = season ? Number(season) : 1;
    let targetEp = episode ? Number(episode) : 1;

    // Continuous Season 1 numbering adjustment (e.g. Blue Box S1 E28 -> Season 2 Ep 3)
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
    if (!pageHtml) return [];

    // Unescape Next.js RSC script payload quotes
    const cleanHtml = pageHtml.replace(/\\"/g, '"').replace(/\\\\/g, "\\");

    const streams = [];
    const seenIds = new Set();

    // Strategy A: Parse Next.js JSON episode objects ("episodeNumber": X ... "links": [ ... ])
    const epBlockRegex = /"(?:episodeNumber|episode|number)"\s*:\s*(\d+)\b([\s\S]{0,3500}?)(?="(?:episodeNumber|episode|number)"\s*:\s*\d+\b|<\/script>)/gi;
    let epBlock;
    while ((epBlock = epBlockRegex.exec(cleanHtml)) !== null) {
      const epNum = Number(epBlock[1]);
      if (epNum !== targetEp) continue;

      const blockContent = epBlock[2];
      const itemRegex = /\{[^{}]*"streamUrl"\s*:\s*"https?:\/\/dl\.aniabyss\.xyz\/watch\/([a-f0-9]+)"[^{}]*\}/gi;
      let itemMatch;

      while ((itemMatch = itemRegex.exec(blockContent)) !== null) {
        const objStr = itemMatch[0];
        const fileId = itemMatch[1];
        if (seenIds.has(fileId)) continue;
        seenIds.add(fileId);

        const qMatch = objStr.match(/"quality"\s*:\s*"([^"]+)"/i);
        const sMatch = objStr.match(/"fileSize"\s*:\s*"([^"]+)"/i);
        const rawQuality = qMatch ? qMatch[1].toUpperCase() : "1080P";
        const sizeText = sMatch ? ` • ${sMatch[1]}` : "";

        streams.push({
          name: `AniAbyss - ${rawQuality}`,
          title: `${meta.title} S${targetSeason}E${targetEp} [${rawQuality}]${sizeText}`,
          url: `https://dl.aniabyss.xyz/stream/${fileId}`,
          quality: rawQuality === "4K" ? "2160p" : rawQuality.toLowerCase(),
          _order: QUALITY_ORDER[rawQuality] || 99,
          headers: {
            "Referer": `https://dl.aniabyss.xyz/watch/${fileId}`,
            "User-Agent": USER_AGENT
          },
          behaviorHints: {
            bingeGroup: `aniabyss-${rawQuality.toLowerCase()}`
          }
        });
      }
    }

    // Strategy B: Fallback if JSON episode key name differs
    if (streams.length === 0) {
      const watchRegex = /https?:\/\/dl\.aniabyss\.xyz\/watch\/([a-f0-9]+)/gi;
      const allMatches = [...cleanHtml.matchAll(watchRegex)];

      for (let i = 0; i < allMatches.length; i++) {
        const match = allMatches[i];
        const fileId = match[1];
        if (seenIds.has(fileId)) continue;

        const prevEnd = i > 0 ? allMatches[i - 1].index + allMatches[i - 1][0].length : 0;
        const nextStart = i + 1 < allMatches.length ? allMatches[i + 1].index : cleanHtml.length;
        const chunk = cleanHtml.slice(Math.max(prevEnd, match.index - 350), Math.min(nextStart, match.index + 450));

        const epMatch = chunk.match(/\/episode-(\d+)\/([^"'/?#<>\s]+)/i) || chunk.match(/"(?:episodeNumber|episode|number)"\s*:\s*(\d+)/i);
        const epNum = epMatch ? Number(epMatch[1]) : null;
        if (epNum !== targetEp) continue;

        seenIds.add(fileId);
        const qMatch = (epMatch && epMatch[2]) ? [null, epMatch[2]] : chunk.match(/"quality"\s*:\s*"([^"]+)"/i) || chunk.match(/(4K|2160p|1080p|720p|480p)/i);
        const rawQuality = qMatch ? qMatch[1].toUpperCase() : "1080P";
        const sizeMatch = chunk.match(/([\d.]+\s*[GM]i?B)/i);
        const sizeText = sizeMatch ? ` • ${sizeMatch[1]}` : "";

        streams.push({
          name: `AniAbyss - ${rawQuality}`,
          title: `${meta.title} S${targetSeason}E${targetEp} [${rawQuality}]${sizeText}`,
          url: `https://dl.aniabyss.xyz/stream/${fileId}`,
          quality: rawQuality === "4K" ? "2160p" : rawQuality.toLowerCase(),
          _order: QUALITY_ORDER[rawQuality] || 99,
          headers: {
            "Referer": `https://dl.aniabyss.xyz/watch/${fileId}`,
            "User-Agent": USER_AGENT
          },
          behaviorHints: {
            bingeGroup: `aniabyss-${rawQuality.toLowerCase()}`
          }
        });
      }
    }

    streams.sort((a, b) => a._order - b._order);
    return streams.map(({ _order, ...rest }) => rest);
  } catch (err) {
    return [];
  }
}

module.exports = { getStreams };
