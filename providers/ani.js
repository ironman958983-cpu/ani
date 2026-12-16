"use strict";

const cheerio = require("cheerio-without-node-native");

const DEMO_WATCH_URL = "https://dl.aniabyss.xyz/watch/2cf1a9e7ea77d9673cd69051";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function extractAniAbyssStream(watchUrl) {
  // Watch URL ke end se hash ID nikalna (e.g. 2cf1a9e7ea77d9673cd69051)
  const idMatch = watchUrl.match(/\/watch\/([a-f0-9]+)/i);
  if (!idMatch) return null;

  const fileId = idMatch[1];
  const streamUrl = `https://dl.aniabyss.xyz/stream/${fileId}`;

  let title = "[AniAbyss] Classroom of the Elite [S4 Ep 02] [Hindi] [1080p].mkv";
  let sizeText = "162.40 MiB";

  try {
    const res = await fetch(watchUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        "Referer": watchUrl
      }
    });
    const html = await res.text();
    const $ = cheerio.load(html);

    const scrapedTitle = $("h1, h2, .title").first().text().trim();
    if (scrapedTitle) title = scrapedTitle;

    const sizeMatch = html.match(/([\d.]+\s*[GM]i?B)/i);
    if (sizeMatch) sizeText = sizeMatch[1];
  } catch (e) {
    // Fallback metadata use hoga agar page scrape fail ho
  }

  return {
    streamUrl,
    title,
    sizeText
  };
}

async function getStreams(tmdbId, type, season, episode) {
  try {
    const data = await extractAniAbyssStream(DEMO_WATCH_URL);
    if (!data || !data.streamUrl) return [];

    return [
      {
        name: "AniAbyss - 1080p FHD",
        title: `${data.title}\n${data.sizeText}`,
        url: data.streamUrl,
        quality: "1080p",
        headers: {
          "Referer": DEMO_WATCH_URL,
          "User-Agent": USER_AGENT
        },
        behaviorHints: {
          bingeGroup: "aniabyss-1080p"
        }
      }
    ];
  } catch (err) {
    console.log("[AniAbyss] Error:", err.message);
    return [];
  }
}

module.exports = { getStreams };
