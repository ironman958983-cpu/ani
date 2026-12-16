"use strict";

const cheerio = require("cheerio-without-node-native");

const BASE_URL = "https://aniabyss.xyz";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// Debug + Direct Test: Nuvio kya arguments pass kar raha hai woh UI par dikhayega
async function getStreams(tmdbId, type, season, episode) {
  const debugInfo = `ID=${JSON.stringify(tmdbId)} | Type=${type} | S=${season} | E=${episode}`;

  // Test ke liye Blue Box ke actual streams bhi fetch karke dikhayein
  try {
    const targetSeason = Number(season) === 1 && Number(episode) > 25 ? 2 : Number(season) || 1;
    const targetEp = Number(season) === 1 && Number(episode) > 25 ? Number(episode) - 25 : Number(episode) || 1;
    const slug = targetSeason > 1 ? `blue-box-season-${targetSeason}` : "blue-box";

    const res = await fetch(`${BASE_URL}/anime/${slug}`, {
      headers: { "User-Agent": USER_AGENT, "Referer": BASE_URL + "/" }
    });
    const html = await res.text();
    const $ = cheerio.load(html);
    const streams = [];

    $('a[href*="dl.aniabyss.xyz/watch/"]').each((_, el) => {
      const watchUrl = $(el).attr("href");
      const idMatch = watchUrl && watchUrl.match(/\/watch\/([a-f0-9]+)/i);
      const dlHref = $(el).parent().find('a[href*="/episode-"]').attr("href") || "";
      const epMatch = dlHref.match(/\/episode-(\d+)\/([^/?#]+)/i);

      if (idMatch && epMatch && Number(epMatch[1]) === targetEp) {
        const quality = epMatch[2].toUpperCase();
        streams.push({
          name: `AniAbyss - ${quality}`,
          title: `[DEBUG: ${debugInfo}] Blue Box S${targetSeason}E${targetEp} [${quality}]`,
          url: `https://dl.aniabyss.xyz/stream/${idMatch[1]}`,
          quality: quality === "4K" ? "2160p" : quality.toLowerCase(),
          headers: { "Referer": watchUrl, "User-Agent": USER_AGENT }
        });
      }
    });

    if (streams.length > 0) return streams;
  } catch (e) {
    return [{
      name: "AniAbyss Debug Error",
      title: `${debugInfo} | Err: ${e.message}`,
      url: "https://dl.aniabyss.xyz/stream/test"
    }];
  }

  return [{
    name: "AniAbyss Debug Info",
    title: debugInfo,
    url: "https://dl.aniabyss.xyz/stream/test"
  }];
}

module.exports = { getStreams };
