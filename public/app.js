const $=s=>document.querySelector(s);
const form=$("#question-form"),input=$("#question"),submit=$("#submit"),loading=$("#loading"),result=$("#result"),answer=$("#answer"),errorBox=$("#error"),count=$("#char-count"),historyList=$("#history-list"),modeInput=$("#mode"),categoryInput=$("#category");
const KEY="committee-history-v4",MEMORY="committee-memory-v2";
let lastAnswer="",lastQuestion="",lastCase=null;
const dailyCases=[
["Дело о великом откладывании","Если задача занимает десять минут, но откладывается уже неделю, в чём настоящая проблема?"],
["Дело о лишнем выборе","Когда вариантов слишком много, лучше продолжать сравнивать или выбрать достаточно хороший?"],
["Дело о странном плане","Стоит ли менять привычный план, если новый вариант выглядит интереснее, но пока не проверен?"],
["Дело о честном разговоре","Как понять, что разговор пора провести сейчас, а не ждать идеального момента?"],
["Дело о маленьком риске","Когда осторожность помогает, а когда просто мешает попробовать новое?"]
];
function read(key,fallback){try{const v=JSON.parse(localStorage.getItem(key)||"");return Array.isArray(v)?v:fallback}catch{return fallback}}
function getHistory(){return read(KEY,[])}
function getMemory(){return read(MEMORY,[])}
function saveHistory(items){localStorage.setItem(KEY,JSON.stringify(items.slice(0,100)));renderHistory()}
function safeText(tag,cls,value){const el=document.createElement(tag);if(cls)el.className=cls;el.textContent=value;return el}
function renderHistory(){
 const query=($("#history-search")?.value||"").trim().toLowerCase(),filter=$("#history-filter")?.value||"all";
 const items=getHistory().filter(x=>(filter!=="favorites"||x.favorite)&&(!query||(x.question+" "+x.answer+" "+(x.category||"")).toLowerCase().includes(query)));
 historyList.replaceChildren();
 if(!items.length){historyList.append(safeText("p","empty",getHistory().length?"По этому фильтру дел не найдено.":"Пока дел нет. Это даже подозрительно."));return}
 for(const item of items){
  const card=document.createElement("article");card.className="history-item";
  card.append(safeText("p","history-question",item.question),safeText("p","history-answer",item.answer));
  card.append(safeText("div","history-date","#"+item.id+" · "+new Date(item.date).toLocaleString("ru-RU")+" · "+(item.mode||"Советник")+" · "+(item.category||"Общее")));
  const actions=document.createElement("div");actions.className="history-card-actions";
  const fav=safeText("button","copy-button",item.favorite?"★ В избранном":"☆ В избранное");fav.type="button";fav.addEventListener("click",()=>toggleFavorite(item.id));
  const revisit=safeText("button","copy-button","Пересмотреть");revisit.type="button";revisit.addEventListener("click",()=>{input.value="Повторно рассмотри моё дело с учётом новых обстоятельств. Первоначальная ситуация: "+item.question+" Первоначальный вердикт: "+item.answer+" Новые обстоятельства: ";count.textContent=input.value.length+" / 600";input.focus();input.scrollIntoView({behavior:"smooth",block:"center"})});
  const copy=safeText("button","copy-button","Копировать");copy.type="button";copy.addEventListener("click",()=>navigator.clipboard?.writeText("Дело: "+item.question+"\n\nВердикт: "+item.answer));
  actions.append(fav,revisit,copy);card.append(actions);historyList.append(card);
 }
}
function toggleFavorite(id){const items=getHistory().map(x=>x.id===id?{...x,favorite:!x.favorite}:x);saveHistory(items)}
input.addEventListener("input",()=>count.textContent=input.value.length+" / 600");
$("#history-search")?.addEventListener("input",renderHistory);$("#history-filter")?.addEventListener("change",renderHistory);
form.addEventListener("submit",async e=>{
 e.preventDefault();const question=input.value.trim();
 if(question.length<5){errorBox.textContent="Расскажите немного подробнее, чтобы ответ получился полезным.";errorBox.hidden=false;return}
 errorBox.hidden=true;result.hidden=true;loading.hidden=false;submit.disabled=true;
 try{
  const memory=getMemory();
  const response=await fetch("/api/verdict",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({question,mode:modeInput.value,category:categoryInput?.value||"Общее",history:memory.slice(-2).map(x=>({...x,content:String(x.content).slice(0,240)}))}),signal:AbortSignal.timeout(23000)});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Сейчас не получилось получить ответ.");
  lastAnswer=data.answer;lastQuestion=question;lastCase={id:Date.now().toString(36).toUpperCase(),question,answer:data.answer,date:data.issuedAt,mode:modeInput.value,category:categoryInput?.value||"Общее",favorite:false};
  answer.textContent=data.answer;$("#result-time").textContent=new Date(data.issuedAt).toLocaleString("ru-RU");$("#seal").textContent=modeInput.value==="Исследование"?"ИССЛЕДОВАНИЕ ЗАВЕРШЕНО":"РЕШЕНИЕ ВЫНЕСЕНО";result.hidden=false;
  saveHistory([lastCase,...getHistory()]);localStorage.setItem(MEMORY,JSON.stringify(memory.concat([{role:"user",content:question},{role:"assistant",content:data.answer}]).slice(-4)));
 }catch(err){errorBox.textContent=err.name==="TimeoutError"?"Ответ не пришёл вовремя. Запрос остановлен, чтобы экран не зависал. Попробуйте ещё раз.":err.message;errorBox.hidden=false}
 finally{loading.hidden=true;submit.disabled=false}
});
$("#copy").addEventListener("click",async()=>{try{await navigator.clipboard.writeText("Дело: "+lastQuestion+"\n\nВердикт Комитета:\n"+lastAnswer);$("#copy").textContent="Скопировано"}catch{$("#copy").textContent="Не удалось скопировать"}});
$("#print").addEventListener("click",()=>{const w=window.open("","_blank");if(!w)return;const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));w.document.write("<!doctype html><meta charset='utf-8'><title>Вердикт Комитета</title><style>body{font:16px/1.65 Georgia,serif;max-width:760px;margin:50px auto;color:#222}h1{font-weight:400}small{color:#777}</style><h1>Комитет по сомнительным решениям</h1><small>Основатель: Клупа · "+esc(new Date().toLocaleDateString("ru-RU"))+"</small><h2>Дело</h2><p>"+esc(lastQuestion)+"</p><h2>Вердикт</h2><p>"+esc(lastAnswer)+"</p>");w.document.close();w.print()});
$("#clear-history").addEventListener("click",()=>{if(!confirm("Удалить архив и локальный контекст на этом устройстве?"))return;localStorage.removeItem(KEY);localStorage.removeItem(MEMORY);renderHistory()});
$("#export-history").addEventListener("click",()=>{const blob=new Blob([JSON.stringify(getHistory(),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="komitet-archive.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});
$("#use-daily").addEventListener("click",()=>{input.value=$("#daily-case").textContent;count.textContent=input.value.length+" / 600";input.focus();$("#question-form").scrollIntoView({behavior:"smooth"})});
function setDaily(){const day=Math.floor(Date.now()/86400000),item=dailyCases[day%dailyCases.length];$("#daily-title").textContent=item[0];$("#daily-case").textContent=item[1]}
function setSeason(){const now=new Date(),month=now.getMonth()+1,day=now.getDate();let season=month===12||month<=2?"winter":month<=5?"spring":month<=8?"summer":"autumn";const newYear=(month===12&&day>=20)||(month===1&&day<=7);document.documentElement.dataset.season=season;if(newYear)document.documentElement.dataset.festival="newyear";const names={winter:"Зима",spring:"Весна",summer:"Лето",autumn:"Осень"};const status=$(".status");if(status)status.innerHTML="<i></i> система активна · "+(newYear?"новогодний режим":names[season].toLowerCase())}
function addPetals(){if(window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;const season=document.documentElement.dataset.season||"spring",layer=document.createElement("div");layer.className="petal-layer";layer.setAttribute("aria-hidden","true");document.body.append(layer);const n=season==="winter"?24:season==="summer"?18:16;for(let i=0;i<n;i++){const p=document.createElement("i");p.className="falling-petal";p.style.setProperty("--x",Math.random()*100+"%");p.style.setProperty("--size",(season==="winter"?3+Math.random()*5:7+Math.random()*8)+"px");p.style.setProperty("--duration",(season==="winter"?8+Math.random()*12:15+Math.random()*19)+"s");p.style.setProperty("--delay",-Math.random()*30+"s");p.style.setProperty("--rotation",Math.random()*180+"deg");p.style.setProperty("--drift",(Math.random()*100-50)+"px");p.style.setProperty("--opacity",(.25+Math.random()*.38).toFixed(2));layer.append(p)}}
const founderSecret=$("#founder-secret");if(founderSecret){let clicks=0,timer;const tap=()=>{clicks++;clearTimeout(timer);if(clicks>=3){location.assign("/admin");return}timer=setTimeout(()=>clicks=0,1800)};founderSecret.addEventListener("click",tap);founderSecret.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();tap()}})}
setSeason();setDaily();addPetals();renderHistory();