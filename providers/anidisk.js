"use strict";

const cheerio = require("cheerio-without-node-native");

const SITE_URL = "https://anidisk.org";
const API_BASE = "https://api.deadbase.host/api/v1/public";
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

function unpackJS(html) {
  const packedRegex = /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\)/g;
  let unpackedAll = "";
  let match;

  while ((match = packedRegex.exec(html)) !== null) {
    let p = match[1];
    const a = parseInt(match[2], 10);
    let c = parseInt(match[3], 10);
    const k = match[4].split("|");

    const encode = (num) => {
      const prefix = num < a ? "" : encode(Math.floor(num / a));
      const rem = num % a;
      const suffix = rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36);
      return prefix + suffix;
    };

    while (c--) {
      if (k[c]) {
        p = p.replace(new RegExp("\\b" + encode(c) + "\\b", "g"), k[c]);
      }
    }
    unpackedAll += "\n" + p;
  }

  return unpackedAll;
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
        return { title, allTitles: [title, data.original_name].filter(Boolean) };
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

async function tryFetchWatchPage(url) {
  try {
    const res = await fetchWithTimeout(url, {
      headers: { "User-Agent": USER_AGENT, "Referer": `${SITE_URL}/` }
    }, 6000);
    if (res.ok) {
      const html = await res.text();
      if (html.includes("link_server_id")) return html;
    }
  } catch (err) {}
  return null;
}

async function findWatchHtml(titles, season, episode) {
  const s = season ? Number(season) : 1;
  const e = episode ? Number(episode) : 1;
  const candidateUrls = new Set();

  for (const t of titles) {
    const base = slugify(t);
    if (!base) continue;
    const compact = base.replace(/-/g, "");

    candidateUrls.add(`${SITE_URL}/watch/${base}/${s}/${e}`);
    if (compact !== base) candidateUrls.add(`${SITE_URL}/watch/${compact}/${s}/${e}`);

    // Handle anime listed as separate entries per season (e.g. /watch/name-season-2/1/1)
    if (s > 1) {
      candidateUrls.add(`${SITE_URL}/watch/${base}-season-${s}/1/${e}`);
      candidateUrls.add(`${SITE_URL}/watch/${base}-${s}/1/${e}`);
    }
  }

  for (const url of candidateUrls) {
    const html = await tryFetchWatchPage(url);
    if (html) return html;
  }

  // Fallback: Search DeadBase API and test top 5 matches
  for (const t of titles) {
    try {
      const searchRes = await fetchWithTimeout(`${API_BASE}/search?q=${encodeURIComponent(t)}`, {
        headers: { "User-Agent": USER_AGENT, "Origin": SITE_URL, "Referer": `${SITE_URL}/` }
      }, 6000);
      if (searchRes.ok) {
        const json = await searchRes.json();
        const items = (json?.data || json?.results || (Array.isArray(json) ? json : [])).slice(0, 5);
        for (const item of items) {
          if (!item?.slug) continue;
          const html1 = await tryFetchWatchPage(`${SITE_URL}/watch/${item.slug}/${s}/${e}`);
          if (html1) return html1;

          if (s > 1) {
            const html2 = await tryFetchWatchPage(`${SITE_URL}/watch/${item.slug}/1/${e}`);
            if (html2) return html2;
          }
        }
      }
    } catch (err) {}
  }

  return null;
}

async function isPlayableHls(masterUrl, headers) {
  try {
    const mRes = await fetchWithTimeout(masterUrl, { headers }, 7000);
    if (!mRes.ok) return false;
    const mText = await mRes.text();
    if (!mText.includes("#EXTM3U")) return false;

    const firstUri = mText.split("\n").find((l) => l.trim() && !l.startsWith("#"));
    if (!firstUri) return true;

    const subUrl = new URL(firstUri.trim(), masterUrl).href;
    const sRes = await fetchWithTimeout(subUrl, { headers }, 7000);
    if (!sRes.ok) return false;
    const sText = await sRes.text();
    if (!sText.includes("#EXTM3U")) return false;

    const segLine = sText.split("\n").find((l) => l.trim() && !l.startsWith("#"));
    if (!segLine) return true;

    const segUrl = new URL(segLine.trim(), subUrl).href;
    const segRes = await fetchWithTimeout(segUrl, { headers }, 7000);
    return segRes.ok;
  } catch (e) {
    return false;
  }
}

async function resolveServerStream(server, metaTitle, season, episode) {
  try {
    const res = await fetchWithTimeout(`${API_BASE}/watch/${server.id}/resolve`, {
      headers: {
        "User-Agent": USER_AGENT,
        "Origin": SITE_URL,
        "Referer": `${SITE_URL}/`
      }
    }, 8000);

    if (!res.ok) return null;
    const data = await res.json();
    let embedUrl = data?.embed_url;
    if (!embedUrl) return null;

    embedUrl = embedUrl.replace(/^https?:\/\/hgcloud\.to\//i, "https://vibuxer.com/");

    const embedRes = await fetchWithTimeout(embedUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        "Referer": `${SITE_URL}/`
      }
    }, 9000);

    if (!embedRes.ok) return null;
    const embedHtml = await embedRes.text();
    const embedOrigin = new URL(embedUrl).origin;

    const unpacked = embedHtml.includes("eval(function(p,a,c,k,e,d)") ? unpackJS(embedHtml) : embedHtml;
    const candidates = [];

    const linksMatch = unpacked.match(/var\s+links\s*=\s*(\{[^}]+\})/);
    if (linksMatch) {
      try {
        const linksObj = JSON.parse(linksMatch[1]);
        for (const key of ["hls4", "hls3", "hls2"]) {
          if (linksObj[key]) candidates.push(linksObj[key]);
        }
      } catch (e) {}
    }

    if (candidates.length === 0) {
      const fallbackMatch = unpacked.match(/["']((?:https?:\/\/|\/)[^"']+\.(?:m3u8|txt)[^"']*)["']/i);
      if (fallbackMatch) candidates.push(fallbackMatch[1]);
    }

    const streamHeaders = {
      "Referer": embedUrl,
      "Origin": embedOrigin,
      "User-Agent": USER_AGENT
    };

    let workingUrl = null;
    for (const raw of candidates) {
      const fullUrl = raw.startsWith("/") ? embedOrigin + raw : raw;
      if (await isPlayableHls(fullUrl, streamHeaders)) {
        workingUrl = fullUrl;
        break;
      }
    }

    if (!workingUrl) return null;

    return {
      name: `AniDisk - ${server.name}`,
      title: `${metaTitle} S${season}E${episode} [${server.name} • Multi-Audio]`,
      url: workingUrl,
      quality: "1080p",
      headers: streamHeaders,
      behaviorHints: {
        bingeGroup: `anidisk-${server.name.toLowerCase()}`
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

    const targetSeason = season ? Number(season) : 1;
    const targetEp = episode ? Number(episode) : 1;

    const watchHtml = await findWatchHtml(meta.allTitles, targetSeason, targetEp);
    if (!watchHtml) return [];

    const cleanHtml = watchHtml.replace(/\\"/g, '"');
    const serverRegex = /\{"name"\s*:\s*"([^"]+)"\s*,\s*"link_server_id"\s*:\s*(\d+)/g;
    const servers = [];
    const seenIds = new Set();
    let match;

    while ((match = serverRegex.exec(cleanHtml)) !== null) {
      const name = match[1];
      const id = Number(match[2]);
      if (seenIds.has(id) || name.toLowerCase() === "hydrax") continue;
      seenIds.add(id);
      servers.push({ name, id });
    }

    if (servers.length === 0) return [];

    servers.sort((a, b) => (b.name.toLowerCase().includes("streamhg") ? 1 : 0) - (a.name.toLowerCase().includes("streamhg") ? 1 : 0));

    const results = await Promise.all(
      servers.map((srv) => resolveServerStream(srv, meta.title, targetSeason, targetEp))
    );

    return results.filter(Boolean);
  } catch (err) {
    return [];
  }
}

module.exports = { getStreams };
