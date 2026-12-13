const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = process.env.PORT || 3000;
const INDEX_PATH = path.join(__dirname, "index.html");

const ALIASES = {
"из моего окна": ["Through My Window", "A traves de mi ventana"],
"моя вина": ["Culpa mia", "Culpa mía", "My Fault"],
"гарри поттер": ["Harry Potter", "Гарри Поттер и философский камень"],
"унесенные призраками": ["Spirited Away", "Sen to Chihiro no Kamikakushi"],
"заклятие": ["The Conjuring"]
};

function normText(str) {
return String(str || "")
.toLowerCase()
.replace(/ё/g, "е")
.replace(/[^a-zа-я0-9]+/gi, " ")
.trim();
}

function extractQueryAndYear(rawQuery, explicitYear) {
const cleanedRaw = String(rawQuery || "").replace(/\s+/g, " ").trim();
const yearMatch = cleanedRaw.match(/\b(19\d{2}|20\d{2})\b/);
const year = String(explicitYear || (yearMatch ? yearMatch[1] : "")).trim();
const title = cleanedRaw
.replace(/\b(19\d{2}|20\d{2})\b/g, " ")
.replace(/\s+/g, " ")
.trim() || cleanedRaw;
return { title, year };
}

function scoreMatch(candidateTitle, candidateYear, queryTitle, queryYear) {
const a = normText(candidateTitle);
const b = normText(queryTitle);
if (!a || !b) return 0;

let score = 0;
if (a === b) score += 100;
else if (a.startsWith(b) || b.startsWith(a)) score += 80;
else if (a.includes(b) || b.includes(a)) score += 65;
else {
const tokens = b.split(/\s+/).filter((t) => t.length > 1);
if (tokens.length) {
const hits = tokens.filter((t) => a.includes(t)).length;
score += Math.round((hits / tokens.length) * 50);
}
}

if (queryYear && candidateYear) {
if (String(candidateYear) === String(queryYear)) score += 35;
else score -= 20;
}
return score;
}

function buildSearchTerms(title) {
const n = normText(title);
const terms = [title];
if (n && n !== title) terms.push(n);
for (const [key, list] of Object.entries(ALIASES)) {
if (n.includes(key) || key.includes(n)) {
for (const alt of list) terms.push(alt);
}
}
return Array.from(new Set(terms.map((t) => t.trim()).filter(Boolean)));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
return await fetch(url, { ...options, signal: controller.signal });
} finally {
clearTimeout(timer);
}
}

async function searchFilmixSingleTerm(term, queryYear, filmixBase) {
const base = (filmixBase || "https://filmix.gg").replace(/\/+$/, "");
const q = encodeURIComponent(term);
const candidates = [];

try {
const resp = await fetchWithTimeout(`${base}/search/${q}`, {
headers: {
"User-Agent": "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
"Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
}
});
if (!resp.ok) return candidates;
const html = await resp.text();

const blocks = html.match(/<article[^>]*>[\s\S]*?<\/article>/gi) || [];
for (const block of blocks) {
const linkMatch =
block.match(/href="(https?:\/[^"]+?.html)"/i) ||
block.match(/href="(\/[^"]+?.html)"/i);
if (!linkMatch) continue;

let href = linkMatch[1];
if (href.startsWith("/")) href = `${base}${href}`;

const titleMatch =
block.match(/itemprop="name"[^>]*>([^<]+)<\/[^>]+>/i) ||
block.match(/class="[^"]*name[^"]*"[^>]*>\s*<a[^>]*>([^<]+)<\/a>/i) ||
block.match(/title="([^"]+)"/i);

const rawTitle = titleMatch ? titleMatch[1] : term;
const title = rawTitle
.replace(/"/g, '"')
.replace(/&/g, "&")
.replace(/'/g, "'")
.trim();

const yearMatch = block.match(/\b(19\d{2}|20\d{2})\b/);
const year = yearMatch ? yearMatch[1] : "";
    
const imgMatch = block.match(/(?:data-src|data-original|data-lazy-src)="([^"]+)"/i) || block.match(/<img[^>]+src="([^"]+)"/i);
let poster = imgMatch ? imgMatch[1] : "";
if (poster.startsWith("//")) poster = `https:${poster}`;
else if (poster.startsWith("/")) poster = `${base}${poster}`;


candidates.push({
title,
year,
poster,
watch_url: href,
kind: "Filmix",
score: scoreMatch(title, year, term, queryYear)
});
}
} catch {}

return candidates;
}

async function searchFallbackCatalog(term, queryYear) {
const results = [];
try {
    const resp = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=movie&limit=8`
    );
    if (resp.ok) {
      const data = await resp.json();
      for (const item of data.results || []) {
        const title = item.trackName || item.collectionName || "";
        if (!title) continue;
        const year = item.releaseDate ? String(item.releaseDate).slice(0, 4) : "";
        const poster = (item.artworkUrl100 || "")
          .replace(/^http:\/\//i, "https://")
          .replace(/\/\d+x\d+bb\.jpg$/i, "/600x900bb.jpg");
        results.push({ title, year, poster, watch_url: "", description: item.shortDescription || "", kind: "Каталог", score: scoreMatch(title, year, term, queryYear) });
      }
    }

} catch {}
return results;
}

async function resolveAllCandidates(rawQuery, explicitYear, section, filmixBase) {
const { title: queryTitle, year: queryYear } = extractQueryAndYear(rawQuery, explicitYear);
const terms = buildSearchTerms(queryTitle);
const all = [];

if (section !== "videos") {
for (const term of terms) {
const found = await searchFilmixSingleTerm(term, queryYear, filmixBase);
for (const item of found) {
all.push({
...item,
_score: Math.max(item.score || 0, scoreMatch(item.title, item.year, queryTitle, queryYear))
});
}
if (all.some((x) => x._score >= 80)) break;
}
}

if (!all.length) {
for (const term of terms.slice(0, 3)) {
const fallback = await searchFallbackCatalog(term, queryYear);
for (const item of fallback) {
all.push({
...item,
_score: Math.max(item.score || 0, scoreMatch(item.title, item.year, queryTitle, queryYear))
});
}
}
}

const seen = new Set();
return all
.filter((item) => {
const key = `${normText(item.title)}|${item.watch_url || item.poster || ""}`;
if (seen.has(key)) return false;
seen.add(key);
return true;
})
.sort((a, b) => b._score - a._score)
.slice(0, 8)
.map(({ _score, ...rest }) => rest);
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
const rawQ = (reqUrl.searchParams.get("q") || "").trim();
const explicitYear = (reqUrl.searchParams.get("year") || "").trim();
const section = (reqUrl.searchParams.get("section") || "movies").trim();
const filmixBase = (reqUrl.searchParams.get("filmix") || "https://filmix.gg/").trim();

if (!rawQ) {
res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
res.end(JSON.stringify({ watch_url: "", candidates: [] }));
return;
}

const { title, year } = extractQueryAndYear(rawQ, explicitYear);
const candidates = await resolveAllCandidates(title, year, section, filmixBase);
const best = candidates[0] || null;

res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
res.end(JSON.stringify({
query: title,
year,
watch_url: best ? best.watch_url : "",
poster: best ? best.poster : "",
title: best ? best.title : title,
description: best && best.description ? best.description : "",
candidates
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
