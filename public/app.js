const form=document.querySelector("#question-form"),input=document.querySelector("#question"),submit=document.querySelector("#submit"),loading=document.querySelector("#loading"),result=document.querySelector("#result"),answer=document.querySelector("#answer"),errorBox=document.querySelector("#error"),count=document.querySelector("#char-count"),historyList=document.querySelector("#history-list");
const KEY="committee-history-v2";let lastAnswer="";
function getHistory(){try{return JSON.parse(localStorage.getItem(KEY)||"[]")}catch{return []}}
function saveHistory(items){localStorage.setItem(KEY,JSON.stringify(items.slice(0,12)));renderHistory()}
function renderHistory(){const items=getHistory();historyList.replaceChildren();if(!items.length){const p=document.createElement("p");p.className="empty";p.textContent="Пока ни одного дела. Подозрительно спокойно.";historyList.append(p);return}
 for(const item of items){const card=document.createElement("article");card.className="history-item";const q=document.createElement("p");q.className="history-question";q.textContent=item.question;const a=document.createElement("p");a.className="history-answer";a.textContent=item.answer;const d=document.createElement("div");d.className="history-date";d.textContent=new Date(item.date).toLocaleString("ru-RU");card.append(q,a,d);historyList.append(card)}}
input.addEventListener("input",()=>count.textContent=input.value.length+" / 600");
form.addEventListener("submit",async e=>{e.preventDefault();const question=input.value.trim();if(question.length<5){errorBox.textContent="Сформулируйте вопрос чуть подробнее.";errorBox.hidden=false;return}
 errorBox.hidden=true;result.hidden=true;loading.hidden=false;submit.disabled=true;
 try{const response=await fetch("/api/verdict",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({question})});const data=await response.json();if(!response.ok)throw new Error(data.error||"Комиссия временно недоступна.");lastAnswer=data.answer;answer.textContent=data.answer;document.querySelector("#result-time").textContent=new Date(data.issuedAt).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});result.hidden=false;const items=getHistory();items.unshift({question,answer:data.answer,date:data.issuedAt});saveHistory(items)}
 catch(err){errorBox.textContent=err.message;errorBox.hidden=false}
 finally{loading.hidden=true;submit.disabled=false}
});
document.querySelector("#copy").addEventListener("click",async()=>{try{await navigator.clipboard.writeText(lastAnswer);document.querySelector("#copy").textContent="Скопировано"}catch{document.querySelector("#copy").textContent="Не удалось скопировать"}});
document.querySelector("#clear-history").addEventListener("click",()=>{localStorage.removeItem(KEY);renderHistory()});
renderHistory();
