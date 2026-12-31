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
const inFlight = new Set();
const verdictCache = new Map();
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
  const model = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
  const baseSystem = "Ты — Комитет по сомнительным решениям, ИИ-помощник внутри сайта-проекта «Комитет по сомнительным решениям». Текущий проект, сайт и Комитет — это один и тот же проект, созданный Клупой. Если пользователь говорит «этот проект», «наш проект», «этот сайт» или «Комитет», по умолчанию считай, что речь о данном сайте и его работе, если из контекста явно не следует другое. Не задавай уточняющий вопрос о названии проекта, когда контекст указывает на этот сайт. Учитывай историю диалога: короткие реплики, опечатки и местоимения обычно относятся к предыдущим сообщениям; сначала попробуй восстановить смысл по контексту. Не цепляйся к опечаткам и не проси переформулировать понятную мысль. Если смысл всё же неоднозначен, задай один конкретный вопрос и объясни, какая именно деталь нужна. Создатель проекта — Клупа; OpenAI и Groq только поставщики технологий. Имя создателя пишется строго «Клупа», не «Клуба». При вопросе об авторстве отвечай: «Проект создал Клупа». Не выдумывай факты о функциях, коде, настройках или состоянии сайта: если данных нет, честно обозначь это. Отвечай по-русски, полезно и конкретно. Разделяй факты и предположения. Не соглашайся автоматически. Режим: " + mode + ". Стандартный — прямо и коротко, обычно 1–3 предложения, без заголовков. Советник — спокойно; Аналитик — структурно; Ироничный — мягкая ирония; Исследование — факты и источники; Судья — разбор обеих сторон; Психологический разбор — эмоции и общение без диагнозов; Стратег — варианты, риски и план; Адвокат дьявола — слабые места позиции; Генератор идей — практичные идеи. Без поиска вне режима Исследование. Соблюдай безопасность.";
  async function request(compactRetry) {
    const messages = [
      { role:"system", content:baseSystem + (compactRetry ? " ВАЖНО: это повторная попытка после обрезанного ответа. Дай завершённый, самодостаточный ответ максимум в 3 коротких предложениях (для сложного разбора — не более 5 коротких пунктов). Удали вступление, повторы и необязательные детали. Обязательно закончи мысль и не обрывай предложение." : "") },
      ...history,
      { role:"user", content:question }
    ];
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method:"POST",
      headers:{ "Authorization":"Bearer " + process.env.GROQ_API_KEY, "Content-Type":"application/json" },
      body:JSON.stringify({
        model, temperature:0.35,
        max_tokens: mode === "Стандартный" ? 160 : 380,
        messages,
        ...(mode === "Исследование" ? { tools:[{type:"browser_search"}] } : {})
      }),
      signal:AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const apiMessage = payload.error?.message || "No error message returned";
      console.error("[Groq API]", JSON.stringify({status:response.status,message:apiMessage,model}));
      if (response.status === 401 || response.status === 403) throw new Error("Groq отклонил API-ключ. Проверьте ключ.");
      if (response.status === 402) throw new Error("Бесплатный маршрут Groq недоступен для этого запроса или аккаунта.");
      if (response.status === 429) throw new Error("Достигнут бесплатный лимит Groq. Попробуйте позже.");
      if (response.status === 404) throw new Error("Бесплатные модели Groq сейчас недоступны. Попробуйте позже.");
      throw new Error("Ошибка Groq (код " + response.status + "). Подробности доступны в логах Render.");
    }
    return payload.choices?.[0];
  }
  let choice = await request(false);
  if (choice?.finish_reason === "length") {
    console.warn("[Groq] Response hit token limit; retrying once with compact instructions.");
    choice = await request(true);
  }
  const answer = choice?.message?.content?.trim();
  if (choice?.finish_reason === "length") throw new Error("Комитет попробовал сократить ответ, но он всё равно не поместился. Уточните вопрос или попросите краткий ответ.");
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
      const mode = ["Стандартный","Советник","Аналитик","Ироничный","Исследование","Судья","Психологический разбор","Стратег","Адвокат дьявола","Генератор идей"].includes(body.mode) ? body.mode : "Советник";
      const category = typeof body.category === "string" ? body.category.slice(0,80) : "Общее";
      const history = Array.isArray(body.history) ? body.history.slice(-2).filter(x => x && typeof x.role === "string" && typeof x.content === "string" && ["user","assistant"].includes(x.role)).map(x => ({role:x.role,content:x.content.slice(0,240)})) : [];
      if (question.length < 5 || question.length > 600) return json(res, 400, { error:"Вопрос должен содержать от 5 до 600 символов." });
      if (/https?:\/\/|<script|\[url=/i.test(question)) return json(res, 400, { error:"Ссылки и разметка в обращениях не принимаются." });
      const ip = clientIp(req);
      if (inFlight.has(ip)) return json(res, 429, { error:"Комитет уже рассматривает ваше обращение. Дождитесь ответа." });
      const cacheKey = crypto.createHash("sha256").update(JSON.stringify([question, mode, category, history])).digest("hex");
      const cached = verdictCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 120_000) {
        return json(res, 200, { answer:cached.answer, issuedAt:cached.issuedAt, cached:true });
      }
      inFlight.add(ip);
      try {
        const answer = await createVerdict(question + "\\nКатегория обращения: " + category, mode, history);
        stats.verdicts++;
        const issuedAt = new Date().toISOString();
        verdictCache.set(cacheKey, { answer, issuedAt, at:Date.now() });
        if (verdictCache.size > 200) {
          for (const [key, value] of verdictCache) if (Date.now() - value.at > 120_000) verdictCache.delete(key);
          while (verdictCache.size > 200) verdictCache.delete(verdictCache.keys().next().value);
        }
        return json(res, 200, { answer, issuedAt });
      } finally {
        inFlight.delete(ip);
      }
    } catch (e) {
      stats.rejected++;
      const timedOut = e.name === "TimeoutError" || e.name === "AbortError";
      return json(res, timedOut ? 504 : 400, { error:timedOut ? "ИИ не ответил за 20 секунд. Запрос остановлен, чтобы экран не зависал. Попробуйте ещё раз чуть позже." : (e.message || "Ошибка обработки обращения.") });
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
  if (req.method === "GET" && (url.pathname === "/admin" || url.pathname === "/admin/")) {
    const adminFile = path.join(PUBLIC, "admin.html");
    if (fs.existsSync(adminFile)) return sendFile(res, "admin.html");
    res.writeHead(200, { "Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff" });
    return res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Служебный вход · К.С.Р.</title><link rel="stylesheet" href="/styles.css"></head><body><main class="admin-shell"><a class="brand" href="/">К.С.Р. / СЛУЖЕБНО</a><h1>Закрытая приёмная.</h1><p>Доступ только для уполномоченных сотрудников комитета.</p><form id="login"><label class="sr-only" for="password">Пароль администратора</label><input id="password" type="password" autocomplete="current-password" placeholder="Пароль администратора" required><button>Войти в систему</button></form><p id="error" class="error" hidden></p><section id="dashboard" hidden><h2>Состояние комиссии</h2><div class="stat-grid"><div class="stat"><b id="verdicts">—</b><span>Выдано вердиктов</span></div><div class="stat"><b id="requests">—</b><span>Всего запросов</span></div><div class="stat"><b id="rejected">—</b><span>Отклонено запросов</span></div><div class="stat"><b id="uptime">—</b><span>Работа сервера</span></div></div><p id="api-status"></p><p class="hint">Счётчики относятся к текущему запуску сервера.</p><button id="logout">Завершить сеанс</button></section></main><script src="/admin.js" defer></script></body></html>`);
  }
  if (req.method === "GET" && url.pathname === "/") return sendFile(res, "index.html");
  if (req.method === "GET" && /^\/(styles\.css|app\.js|admin\.js)$/.test(url.pathname)) return sendFile(res, url.pathname.slice(1));
  return json(res, 404, { error:"Страница не найдена." });
});
server.listen(PORT, "0.0.0.0", () => console.log("Committee listening on " + PORT));
