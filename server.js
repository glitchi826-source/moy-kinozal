const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = process.env.PORT || 3000;
const INDEX_PATH = path.join(__dirname, "index.html");

function scoreMatch(candidateTitle, candidateYear, queryTitle, queryYear) {
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, " ").trim();
  const a = norm(candidateTitle);
  const b = norm(queryTitle);
  let score = 0;
  if (!a || !b) return 0;
  if (a === b) score += 100;
  else if (a.includes(b) || b.includes(a)) score += 65;
  else {
    const tokens = b.split(/\s+/).filter(Boolean);
    const hits = tokens.filter((t) => a.includes(t)).length;
    score += Math.round((hits / Math.max(tokens.length, 1)) * 45);
  }
  if (queryYear && candidateYear) {
    if (String(candidateYear) === String(queryYear)) score += 35;
    else score -= 25;
  }
  return score;
}

async function searchFilmixCandidates(queryTitle, queryYear, filmixBase) {
  const base = (filmixBase || "https://filmix.gg/").replace(/\/+$/, "");
  const q = encodeURIComponent([queryTitle, queryYear].filter(Boolean).join(" ").trim());
  const candidates = [];
  try {
    const resp = await fetch(`${base}/search/${q}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
      }
    });
    if (!resp.ok) return candidates;
    const html = await resp.text();
    const articleRegex = /<article[^>]*>([\s\S]*?)<\/article>/gi;
    let m;
    while ((m = articleRegex.exec(html)) !== null) {
      const block = m[1];
      const linkMatch = block.match(/href="(https?:\/\/[^"]+?\.html)"/i) || block.match(/href="(\/[^"]+?\.html)"/i);
      if (!linkMatch) continue;
      let href = linkMatch[1];
      if (href.startsWith("/")) href = `${base}${href}`;

      const titleMatch =
        block.match(/itemprop="name"[^>]*>([^<]+)</i) ||
        block.match(/class="[^"]*name[^"]*"[^>]*>\s*<a[^>]*>([^<]+)<\/a>/i) ||
        block.match(/title="([^"]+)"/i);
      const title = titleMatch ? titleMatch[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim() : queryTitle;

      const yearMatch = block.match(/\b(19\d{2}|20\d{2})\b/);
      const year = yearMatch ? yearMatch[1] : "";

      const imgMatch = block.match(/data-src="([^"]+)"/i) || block.match(/<img[^>]+src="([^"]+)"/i);
      let poster = imgMatch ? imgMatch[1] : "";
      if (poster && poster.startsWith("/")) poster = `${base}${poster}`;

      candidates.push({
        title,
        year,
        poster,
        watch_url: href,
        kind: "Фильм / Filmix",
        _score: scoreMatch(title, year, queryTitle, queryYear)
      });
    }
  } catch (_) {}
  return candidates.sort((a, b) => b._score - a._score);
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost:" + PORT}`);

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (reqUrl.pathname === "/api/resolve") {
    const q = (reqUrl.searchParams.get("q") || "").trim();
    const year = (reqUrl.searchParams.get("year") || "").trim();
    const section = (reqUrl.searchParams.get("section") || "movies").trim();
    const filmixBase = (reqUrl.searchParams.get("filmix") || "https://filmix.gg/").trim();

    if (!q) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ watch_url: "", candidates: [] }));
      return;
    }

    let candidates = [];
    if (section !== "videos") {
      candidates = await searchFilmixCandidates(q, year, filmixBase);
    }

    const best = candidates[0] || null;
    const watchUrl = best ? best.watch_url : "";

    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      query: q,
      year,
      watch_url: watchUrl,
      poster: best ? best.poster : "",
      title: best ? best.title : q,
      candidates: candidates.slice(0, 8)
    }));
    return;
  }

  if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
    fs.readFile(INDEX_PATH, "utf8", (err, html) => {
      if (err) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Ошибка чтения index.html");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`Мой Кинозал Server API запущен: http://localhost:${PORT}`);
});
