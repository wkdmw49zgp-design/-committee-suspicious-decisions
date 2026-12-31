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
async function createVerdict(question, mode = "Советник", history = []) {
  if (!process.env.GROQ_API_KEY) throw new Error("Сервис ИИ пока не настроен. Администратору нужно добавить API-ключ Groq.");
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": "Bearer " + process.env.GROQ_API_KEY, "Content-Type":"application/json" },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || "openai/gpt-oss-20b",
      temperature: 0.35,
      max_tokens: 480,
      messages: [
        { role:"system", content:"Ты — умный, тёплый и внимательный собеседник проекта «Комитет по сомнительным решениям». Отвечай по-русски ясно, естественно и по существу. Не раздувай простой вопрос в длинную лекцию: обычный ответ — 2–5 коротких предложений. Отвечай только о том, о чём спросили. Не добавляй дальние исторические, литературные и биографические ассоциации, если они прямо не нужны. Если имя или фамилия неоднозначны (например, «Литвин») и из контекста нельзя понять, о ком речь, сначала коротко уточни, кого именно имеют в виду; не выбирай случайного человека и не перечисляй десятки однофамильцев. В режиме «Исследование» ищи только сведения, прямо относящиеся к вопросу, используй не более нескольких надёжных источников и не уходи в смежные темы. Если вопрос простой и не требует свежих фактов, ответь прямо без поиска. Тебя создал Клупа. Это установленный факт о твоём происхождении внутри проекта, а не предмет для поиска или проверки. Если спрашивают, кто тебя создал, отвечай: «Меня создал Клупа». Не приписывай создание OpenAI или Groq: они предоставляют технологии, а создатель проекта — Клупа. Учитывай переданную историю беседы как контекст, но не заявляй, что помнишь что-либо за пределами переданной истории. Стиль ответа выбирай по режиму: «Советник» — спокойно и бережно; «Аналитик» — структурно, с аргументами и альтернативами; «Ироничный» — лёгкая доброжелательная ирония без унижения человека. «Исследование» — используй веб-поиск, когда доступен, сверяй факты и обозначай источники/неопределённость. Не ограничивайся общими фразами: разбирай причины, учитывай контекст, сравнивай варианты и предлагай конкретный следующий шаг. Обычно отвечай 4–8 предложениями, если пользователь не просит кратко. Для актуальных событий и малоизвестных фактов используй встроенный веб-поиск, если доступен. Не выдумывай факты и не притворяйся, что знаешь частную информацию, которой нет в сообщении или истории. Не утверждай, что ты врач, психолог, юрист или другой специалист. Не выдавай опасные инструкции и не помогай с причинением вреда, самоповреждением, наркотиками, алкоголем, оружием, преступлениями или обходом правил; в таких случаях мягко откажи и предложи безопасную альтернативу." },
        { role:"system", content:"Текущий режим общения: " + mode + ". Следуй ему." },
        ...history,
        { role:"user", content: question }
      ],
      ...(mode === "Исследование" ? { tools: [{ type: "browser_search" }] } : {})
    }),
    signal: AbortSignal.timeout(45000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const apiMessage = payload.error?.message || "No error message returned";
    console.error("[Groq API]", JSON.stringify({ status: response.status, message: apiMessage, model: process.env.GROQ_MODEL || "openai/gpt-oss-20b" }));
    if (response.status === 401 || response.status === 403) throw new Error("Groq отклонил API-ключ. Проверьте ключ.");
    if (response.status === 402) throw new Error("Бесплатный маршрут Groq недоступен для этого запроса или аккаунта.");
    if (response.status === 429) throw new Error("Достигнут бесплатный лимит Groq. Попробуйте позже.");
    if (response.status === 404) throw new Error("Бесплатные модели Groq сейчас недоступны. Попробуйте позже.");
    throw new Error("Ошибка Groq (код " + response.status + "). Подробности доступны в логах Render.");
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
      const mode = ["Советник","Аналитик","Ироничный","Исследование"].includes(body.mode) ? body.mode : "Советник";
      const history = Array.isArray(body.history) ? body.history.slice(-8).filter(x => x && typeof x.role === "string" && typeof x.content === "string" && ["user","assistant"].includes(x.role)).map(x => ({role:x.role,content:x.content.slice(0,1200)})) : [];
      if (question.length < 5 || question.length > 600) return json(res, 400, { error:"Вопрос должен содержать от 5 до 600 символов." });
      if (/https?:\/\/|<script|\[url=/i.test(question)) return json(res, 400, { error:"Ссылки и разметка в обращениях не принимаются." });
      const answer = await createVerdict(question, mode, history);
      stats.verdicts++;
      return json(res, 200, { answer, issuedAt:new Date().toISOString() });
    } catch (e) {
      stats.rejected++;
      const timedOut = e.name === "TimeoutError" || e.name === "AbortError";
      return json(res, timedOut ? 504 : 400, { error:timedOut ? "Комитет слишком долго ждал ответ от ИИ. Попробуйте ещё раз." : (e.message || "Ошибка обработки обращения.") });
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
    return json(res, 200, { ...stats, uptimeSeconds:Math.floor((Date.now() - stats.startedAt)/1000), apiConfigured:!!process.env.GROQ_API_KEY });
  }
  if (req.method === "GET" && url.pathname === "/admin") return sendFile(res, "admin.html");
  if (req.method === "GET" && url.pathname === "/") return sendFile(res, "index.html");
  if (req.method === "GET" && /^\/(styles\.css|app\.js|admin\.js)$/.test(url.pathname)) return sendFile(res, url.pathname.slice(1));
  return json(res, 404, { error:"Страница не найдена." });
});
server.listen(PORT, "0.0.0.0", () => console.log("Committee listening on " + PORT));
