const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const MIME = { ".html":"text/html; charset=utf-8", ".css":"text/css; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".svg":"image/svg+xml", ".ico":"image/x-icon" };
const limits = new Map();
const adminLoginLimits = new Map();
const stats = { requests: 0, verdicts: 0, rejected: 0, startedAt: Date.now() };
const WINDOW = 60_000;
const MAX_REQUESTS = 8;

function json(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff", ...headers });
  res.end(JSON.stringify(data));
}
function cookieMap(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf("="); return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))];
  }));
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function sign(value) {
  return crypto.createHmac("sha256", process.env.SESSION_SECRET || "not-configured").update(value).digest("hex");
}
function isAdmin(req) {
  if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) return false;
  const token = cookieMap(req).committee_session || "";
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [expires, signature] = parts;
  if (!/^\d+$/.test(expires) || Number(expires) < Date.now()) return false;
  return safeEqual(signature, sign(expires));
}
function readBody(req, max = 5000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > max) { reject(new Error("Слишком большой запрос")); req.destroy(); }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(data || "{}")); } catch { reject(new Error("Некорректный JSON")); }
    });
    req.on("error", reject);
  });
}
function clientIp(req) {
  // Trust only the direct connection address; do not trust arbitrary forwarded headers.
  return req.socket.remoteAddress || "unknown";
}
function adminLoginAllowed(req) {
  const now = Date.now(), ip = clientIp(req);
  const recent = (adminLoginLimits.get(ip) || []).filter(t => now - t < WINDOW);
  if (recent.length >= 5) { adminLoginLimits.set(ip, recent); return false; }
  recent.push(now); adminLoginLimits.set(ip, recent);
  return true;
}
function rateAllowed(req) {
  const now = Date.now(), ip = clientIp(req);
  const old = limits.get(ip) || [];
  const recent = old.filter(t => now - t < WINDOW);
  if (recent.length >= MAX_REQUESTS) { limits.set(ip, recent); return false; }
  recent.push(now); limits.set(ip, recent);
  if (limits.size > 5000) for (const [key, arr] of limits) if (!arr.length || now - arr[arr.length - 1] > WINDOW) limits.delete(key);
  return true;
}
function sendFile(res, filename) {
  const full = path.resolve(PUBLIC, filename);
  if (!full.startsWith(PUBLIC + path.sep)) return json(res, 403, { error:"Запрещено" });
  fs.readFile(full, (err, body) => {
    if (err) return json(res, 404, { error:"Не найдено" });
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(full)] || "application/octet-stream",
      "X-Content-Type-Options":"nosniff",
      "Referrer-Policy":"strict-origin-when-cross-origin",
      "X-Frame-Options":"DENY",
      "Content-Security-Policy":"default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    });
    res.end(body);
  });
}
async function createVerdict(question) {
  if (!process.env.OPENAI_API_KEY) throw new Error("Сервис ИИ пока не настроен. Администратору нужно добавить API-ключ.");
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": "Bearer " + process.env.OPENAI_API_KEY, "Content-Type":"application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      temperature: 0.72,
      max_tokens: 300,
      messages: [
        { role:"system", content:"Ты — тёплый, спокойный и внимательный собеседник проекта «Комитет». Помогаешь человеку разобраться в сомнениях и повседневных решениях без сарказма, насмешек, высокомерия и канцелярского тона. Отвечай на русском, естественно и по-человечески, обычно 3–6 предложений. Сначала покажи, что понял суть, затем предложи ясный взгляд или один небольшой практичный следующий шаг. Не дави, не морализируй и не обещай, что всё обязательно будет хорошо. Если вопрос лёгкий, можно добавить мягкий добрый юмор. Если тема серьёзная, отвечай бережно и прямо. Не утверждай, что ты врач, психолог, юрист или другой специалист. Не выдавай опасные инструкции и не помогай с причинением вреда, самоповреждением, наркотиками, алкоголем, оружием, преступлениями или обходом правил; в таких случаях мягко откажи и предложи безопасную альтернативу." },
        { role:"user", content: question }
      ]
    })
  });
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": "Bearer " + process.env.OPENAI_API_KEY, "Content-Type":"application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      temperature: 0.9,
      max_tokens: 220,
      messages: [
        { role:"system", content:"Ты — Комитет по сомнительным решениям. Дай короткий, остроумный и понятный вердикт на вопрос пользователя. Стиль ответа: " + style + ". Отвечай на русском, 2–5 предложений. Будь смешным, но не унижай человека. Если вопрос серьёзный, ответь бережно и по делу, без шуток. Не выдавай опасные инструкции и не помогай с причинением вреда, самоповреждением, наркотиками, алкоголем, оружием, преступлениями или обходом правил. В таких случаях мягко откажи и предложи безопасный вариант. Не утверждай, что ты врач, юрист или другой специалист." },
        { role:"user", content: question }
      ]
    })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = response.status === 429 ? "Комиссия перегружена. Попробуйте чуть позже." : "Не удалось получить вердикт. Попробуйте ещё раз.";
    throw new Error(message);
  }
  const answer = payload.choices?.[0]?.message?.content?.trim();
  if (!answer) throw new Error("Комиссия не смогла сформулировать решение.");
  return answer.slice(0, 1200);
}
const server = http.createServer(async (req, res) => {
  stats.requests++;
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok:true });
  if (req.method === "GET" && url.pathname === "/api/admin/status") return json(res, 200, { authenticated:isAdmin(req), configured:!!(process.env.ADMIN_PASSWORD && process.env.SESSION_SECRET) });

  if (req.method === "POST" && url.pathname === "/api/verdict") {
    if (!rateAllowed(req)) { stats.rejected++; return json(res, 429, { error:"Слишком много обращений. Комиссии нужна минута на совещание." }); }
    try {
      const body = await readBody(req);
      const question = typeof body.question === "string" ? body.question.trim() : "";
      if (question.length < 5 || question.length > 600) return json(res, 400, { error:"Вопрос должен содержать от 5 до 600 символов." });
      if (/https?:\/\/|<script|\[url=/i.test(question)) return json(res, 400, { error:"Ссылки и разметка в обращениях не принимаются." });
      const answer = await createVerdict(question);
      stats.verdicts++;
      return json(res, 200, { answer, issuedAt:new Date().toISOString() });
    } catch (e) {
      stats.rejected++;
      return json(res, 400, { error:e.message || "Ошибка обработки обращения." });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/admin/login") {
    if (!adminLoginAllowed(req)) return json(res, 429, { error:"Слишком много попыток входа. Попробуйте позже." });
    if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) return json(res, 503, { error:"Админ-доступ не настроен." });
    if (req.headers.origin && req.headers.host && new URL(req.headers.origin).host !== req.headers.host) return json(res, 403, { error:"Запрос отклонён." });
    try {
      const body = await readBody(req, 2000);
      if (!safeEqual(body.password || "", process.env.ADMIN_PASSWORD)) return json(res, 401, { error:"Неверный пароль." });
      const expires = String(Date.now() + 8 * 60 * 60 * 1000);
      const token = expires + "." + sign(expires);
      return json(res, 200, { ok:true }, { "Set-Cookie":"committee_session=" + encodeURIComponent(token) + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800" });
    } catch { return json(res, 400, { error:"Некорректный запрос." }); }
  }
  if (req.method === "POST" && url.pathname === "/api/admin/logout") {
    return json(res, 200, { ok:true }, { "Set-Cookie":"committee_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0" });
  }
  if (req.method === "GET" && url.pathname === "/api/admin/stats") {
    if (!isAdmin(req)) return json(res, 401, { error:"Требуется авторизация." });
    return json(res, 200, { ...stats, uptimeSeconds:Math.floor((Date.now() - stats.startedAt)/1000), apiConfigured:!!process.env.OPENAI_API_KEY });
  }
  if (req.method === "GET" && url.pathname === "/admin") return sendFile(res, "admin.html");
  if (req.method === "GET" && url.pathname === "/") return sendFile(res, "index.html");
  if (req.method === "GET" && /^\/(styles\.css|app\.js|admin\.js)$/.test(url.pathname)) return sendFile(res, url.pathname.slice(1));
  return json(res, 404, { error:"Страница не найдена." });
});
server.listen(PORT, "0.0.0.0", () => console.log("Committee listening on " + PORT));
