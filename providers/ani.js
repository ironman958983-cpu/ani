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

// 1. Multi-source block-proof Metadata (ARM v1 -> AniList -> Wikidata -> TMDB)
async function getMetadata(tmdbId, type) {
  // Source A: ARM v1 API + AniList GraphQL
  try {
    const armRes = await fetch(`https://arm.haglund.dev/api/v1/ids?service=themoviedb&id=${tmdbId}`);
    if (armRes.ok) {
      const armData = await armRes.json();
      const anilistId = armData && (armData.anilist || (Array.isArray(armData) && armData[0]?.anilist));
      if (anilistId) {
        const query = `query ($id: Int) { Media(id: $id, type: ANIME) { title { english romaji } episodes } }`;
        const alRes = await fetch("https://graphql.anilist.co", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify({ query, variables: { id: Number(anilistId) } })
        });
        if (alRes.ok) {
          const alJson = await alRes.json();
          const media = alJson?.data?.Media;
          if (media?.title) {
            return {
              title: media.title.english || media.title.romaji,
              romaji: media.title.romaji || "",
              s1Count: media.episodes || 25
            };
          }
        }
      }
    }
  } catch (e) {}

  // Source B: Wikidata API (Never blocked by ISPs, maps TMDB TV ID P4983 -> English Label)
  try {
    const wdUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&sites=&format=json&origin=*&props=labels&languages=en&ids=`;
    const searchWd = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P4983=${tmdbId}&format=json`;
    const sRes = await fetch(searchWd, { headers: { "User-Agent": USER_AGENT } });
    if (sRes.ok) {
      const sJson = await sRes.json();
      const qid = sJson?.query?.search?.[0]?.title;
      if (qid) {
        const eRes = await fetch(`${wdUrl}${qid}`, { headers: { "User-Agent": USER_AGENT } });
        if (eRes.ok) {
          const eJson = await eRes.json();
          const label = eJson?.entities?.[qid]?.labels?.en?.value;
          if (label) {
            return { title: label, romaji: "", s1Count: 25 };
          }
        }
      }
    }
  } catch (e) {}

  // Source C: TMDB API fallback
  try {
    const isSeries = type === "series" || type === "tv";
    const endpoint = isSeries ? "tv" : "movie";
    const tmdbRes = await fetch(`https://api.themoviedb.org/3/${endpoint}/${tmdbId}?api_key=439c478a771f35c05022f9feabcca01c`);
    if (tmdbRes.ok) {
      const data = await tmdbRes.json();
      const title = data.name || data.title;
      if (title) {
        const s1 = (data.seasons || []).find((s) => s.season_number === 1);
        return { title, romaji: data.original_name || "", s1Count: s1 ? s1.episode_count : 25 };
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

// 2. Direct slug + /search?q= se AniAbyss page dhoondhna
async function findAnimePage(titles, season) {
  const targetSeason = season ? Number(season) : 1;

  for (const title of titles) {
    if (!title) continue;
    const baseSlug = slugify(title);
    const compactSlug = baseSlug.replace(/-/g, "");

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

    // Search fallback (/search?q=)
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

    // Continuous Season 1 numbering adjustment (e.g. Blue Box S1 E26 -> Season 2 Ep 1)
    if (targetSeason === 1 && targetEp > meta.s1Count) {
      const s2Html = await fetchHtml(`${BASE_URL}/anime/${baseSlug}-season-2`);
      if (s2Html && s2Html.includes("dl.aniabyss.xyz/watch/")) {
        targetSeason = 2;
        targetEp = targetEp - meta.s1Count;
      }
    }

    console.log(`[AniAbyss] Searching: ${meta.title} | S${targetSeason}E${targetEp}`);
    const pageHtml = await findAnimePage([meta.title, meta.romaji], targetSeason);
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
