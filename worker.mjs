const categories = ['Work','Study','Health','Personal','Rest'];
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function clockMinutes(time) {
  const [hour, minute] = time.split(':').map(Number);
  return hour*60+minute;
}
const json = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const keyPattern = /^[a-f0-9]{64}$/;
function newKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function keyId(key) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
  return 'key:'+Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function session(key,showKey=false) {
  return Response.json(showKey?{ok:true,key}:{ok:true},{
    headers:{'Cache-Control':'no-store','Set-Cookie':'__Host-daypair='+key+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000'}
  });
}
const person = (pair,user) => pair.owner === user ? 0 : 1;
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const standalone=env.DAYPAIR_STANDALONE==='1';
    if (url.pathname === '/') return new Response(page.replace('data-standalone="0"',standalone?'data-standalone="1"':'data-standalone="0"'),{headers:{'content-type':'text/html;charset=utf-8','referrer-policy':'no-referrer'}});
    if (url.pathname !== '/api') return new Response('Not found',{status:404});
    const cookie=(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('__Host-daypair='))?.slice(15);
    let user=standalone?(keyPattern.test(cookie)?await keyId(cookie):null):request.headers.get('oai-authenticated-user-id');
    if (!standalone&&!user) return json({error:'Sign in to open your workspace.'},401);
    if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) return json({error:'Invalid request origin.'},403);
    try {
      const db = env.DB;
      const find = () => db.prepare('SELECT * FROM pairs WHERE owner=? OR partner=?').bind(user,user).first();
      let pair = user ? await find() : null;
      if (request.method === 'GET') {
        const day = url.searchParams.get('day') || '';
        if (!pair) return json({pair:null});
        const {results} = await db.prepare('SELECT id,day,title,category,minutes,done,note,start_time,end_time,CASE WHEN member=? THEN 0 ELSE 1 END AS slot FROM tasks WHERE pair_id=? AND day=? ORDER BY start_time IS NULL, start_time, created').bind(pair.owner,pair.id,day).all();
        return json({pair:{names:[pair.owner_name,pair.partner_name],slot:person(pair,user),invite:pair.owner===user&&!pair.partner?pair.invite:null},tasks:results});
      }
      if (request.method !== 'POST') return json({error:'Method unavailable.'},405);
      const b = await request.json();
      if (standalone && b.action==='restore') {
        const key=typeof b.key==='string'?b.key.trim():'';
        if(!keyPattern.test(key))return json({error:'Enter your complete recovery key.'},400);
        user=await keyId(key);
        if(!await find())return json({error:'This recovery key was not found.'},404);
        return session(key);
      }
      if (b.action === 'create' || b.action === 'join') {
        const key=standalone&&!pair?newKey():null;
        if(key)user=await keyId(key);
        const name = typeof b.name==='string' ? b.name.trim().slice(0,40) : '';
        if (!name) return json({error:'Enter your display name.'},400);
        if (pair) return json({error:'You already have a workspace.'},409);
        const result = b.action==='create'
          ? await db.prepare('INSERT INTO pairs(id,owner,invite,owner_name) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM pairs WHERE owner=? OR partner=?)').bind(crypto.randomUUID(),user,crypto.randomUUID(),name,user,user).run()
          : await db.prepare('UPDATE pairs SET partner=?,partner_name=? WHERE invite=? AND partner IS NULL AND NOT EXISTS (SELECT 1 FROM pairs WHERE owner=? OR partner=?)').bind(user,name,String(b.invite),user,user).run();
        if (!result.meta.changes) return json({error:'This workspace invitation is unavailable.'},409);
        return key?session(key,true):json({ok:true});
      }
      if (!pair) return json({error:'Open a workspace first.'},403);
      if (b.action === 'save') {
        const title = typeof b.title==='string' ? b.title.trim().slice(0,100) : '';
        const note = typeof b.note==='string' ? b.note.trim().slice(0,500) : '';
        const start = b.start_time || null;
        const end = b.end_time || null;
        if ((start || end) && (!clockPattern.test(start) || !clockPattern.test(end) || start===end)) {
          return json({error:'Enter different start and end times, or leave both blank.'},400);
        }
        const minutes = start ? (clockMinutes(end)-clockMinutes(start)+1440)%1440 : b.minutes;
        if (!title || !categories.includes(b.category) || !Number.isInteger(minutes) || minutes<0 || minutes>1440 || !/^\d{4}-\d{2}-\d{2}$/.test(b.day)) return json({error:'Check the activity details.'},400);
        const fields = [title,b.category,minutes,b.done?1:0,note,b.day,start,end];
        if (b.id) await db.prepare('UPDATE tasks SET title=?,category=?,minutes=?,done=?,note=?,day=?,start_time=?,end_time=? WHERE id=? AND member=? AND pair_id=?').bind(...fields,b.id,user,pair.id).run();
        else await db.prepare('INSERT INTO tasks(title,category,minutes,done,note,day,start_time,end_time,id,member,pair_id,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(...fields,crypto.randomUUID(),user,pair.id,Date.now()).run();
      } else if (b.action === 'toggle') {
        await db.prepare('UPDATE tasks SET done=? WHERE id=? AND member=? AND pair_id=?').bind(b.done?1:0,b.id,user,pair.id).run();
      } else if (b.action === 'delete') {
        await db.prepare('DELETE FROM tasks WHERE id=? AND member=? AND pair_id=?').bind(b.id,user,pair.id).run();
      } else return json({error:'Unknown action.'},400);
      return json({ok:true});
    } catch (error) {
      console.error(error.message);
      return json({error:'The workspace is temporarily unavailable. Try again.'},503);
    }
  }
};

const page = `<!doctype html>
<html lang="en" data-standalone="0"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="A shared daily task and time tracker for two."><title>Daypair · Daily tracker</title>
<style>
:root{color-scheme:dark;--bg:#0f1117;--panel:#181b24;--edge:#2a2e3c;--muted:#a4aabd;--ink:#f5f4fa;--violet:#b6a2ff;--mint:#76e5bd}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Inter,system-ui,sans-serif}button,input,select,textarea{font:inherit}button,a,input,select,textarea{outline-offset:4px}button{cursor:pointer}button:disabled{opacity:.5;cursor:wait}button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--violet)}.shell{max-width:1220px;margin:auto;padding:0 32px 48px}header{border-bottom:1px solid var(--edge)}.top{max-width:1220px;margin:auto;min-height:75px;padding:12px 32px;display:flex;align-items:center;justify-content:space-between;gap:12px}.brand{display:flex;gap:11px;align-items:center;font-size:23px;letter-spacing:-.7px;font-weight:800}.logo{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;background:var(--violet);color:#22174a;font-size:23px}.btn{border:1px solid #363a4d;border-radius:10px;background:#222533;color:var(--ink);padding:9px 14px;min-height:44px;font-size:14px;font-weight:650}.btn:hover{filter:brightness(1.18)}.primary{background:var(--violet);color:#1d1437;border-color:transparent}.hero{margin:30px 0 22px;padding:29px 32px;border:1px solid #3a3459;border-radius:22px;background:radial-gradient(ellipse at 94% 1%,#45356c 0%,transparent 58%),linear-gradient(115deg,#25203c,#191c2a);display:flex;align-items:end;justify-content:space-between;gap:20px}.kicker{color:#d6c9ff;font-size:14px;font-weight:700}.hero h1{font-size:clamp(32px,5vw,52px);letter-spacing:-.055em;line-height:1.03;margin:9px 0 10px}.muted{color:var(--muted)}p{margin:0}.toolbar,.person,.split,.row{display:flex;align-items:center;gap:10px}.toolbar,.split{justify-content:space-between}.toolbar{margin:20px 0}.date{display:flex;gap:6px;align-items:center}input[type=date]{width:150px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.card{background:var(--panel);border:1px solid var(--edge);border-radius:18px;padding:20px;min-width:0}.avatar{display:grid;place-items:center;height:36px;width:36px;flex:none;border-radius:11px;background:#322957;color:#ddcfff;font-weight:750}.second .avatar{background:#203e37;color:var(--mint)}h2,h3{margin:0;letter-spacing:-.025em}h2{font-size:21px}h3{font-size:16px}.tag{font-size:13px;background:#252839;color:#c7cbdc;border-radius:100px;padding:3px 9px}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:20px 0 13px}.stats div{background:#12151d;border-radius:11px;padding:11px}.stats strong{display:block;font-size:22px;letter-spacing:-.05em}.small{font-size:13px}.bar{background:#282b3b;display:flex;overflow:hidden;height:9px;border-radius:100px;margin:12px 0}.bar span{display:block;height:100%}.legend{display:flex;gap:9px 14px;flex-wrap:wrap}.key:before{content:'';display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--swatch);margin-right:6px}.section{margin:25px 0 12px}.task{min-height:67px;border-top:1px solid var(--edge);padding:11px 0;display:flex;gap:10px;align-items:center}.task:first-of-type{margin-top:9px}.task input{accent-color:var(--violet);height:18px;width:18px;flex:none}.taskText{flex:1;overflow-wrap:anywhere}.task button{padding:5px 9px;min-height:36px}.empty{margin-top:14px;padding:20px 12px;border:1px dashed #34394c;border-radius:12px;color:var(--muted);font-size:14px;text-align:center}.notice{margin:0 0 16px;color:#e2d7ff}.notice:empty{display:none}dialog{width:min(480px,calc(100% - 28px));border:1px solid #433b61;background:#181b25;color:var(--ink);border-radius:18px;padding:24px}dialog::backdrop{background:#080910bd}label{display:grid;gap:6px;font-size:14px;margin:11px 0}input,select,textarea{background:#10131c;color:var(--ink);border:1px solid #363a4d;border-radius:8px;padding:9px 10px;min-width:0}textarea{resize:vertical}.check{display:flex;align-items:center}.check input{width:17px;height:17px;accent-color:var(--violet)}.formActions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-top:18px}.danger{color:#ffadba}.error{color:#ffadba;font-size:14px}.setup{margin-bottom:16px}.setup label{max-width:350px}.example{margin-left:8px}.sub{margin-top:5px}.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}@media(max-width:700px){.shell,.top{padding-left:16px;padding-right:16px}.grid{grid-template-columns:1fr}.hero{padding:22px;align-items:flex-start;flex-direction:column}.toolbar{align-items:flex-start;flex-direction:column}.stats strong{font-size:19px}.card{padding:16px}} 
[hidden]{display:none!important}
:root{--surface:#12151d;--input:#10131c;--button:#222533;--button-edge:#363a4d;--badge:#252839;--badge-ink:#c7cbdc;--hero-a:#25203c;--hero-b:#191c2a;--hero-glow:#45356c;--hero-edge:#3a3459;--track:#242838;--first-avatar:#322957;--first-text:#ddcfff;--second-avatar:#203e37;--on-accent:#1d1437;--notice:#e2d7ff;--error:#ffadba}
:root[data-theme=paper]{color-scheme:light;--bg:#eef2f9;--panel:#fff;--edge:#dbe2ef;--muted:#52617a;--ink:#172139;--violet:#6045cf;--mint:#0d6855;--surface:#f0f3fa;--input:#fff;--button:#fff;--button-edge:#cbd4e6;--badge:#ece8ff;--badge-ink:#4f37a8;--hero-a:#eee6ff;--hero-b:#f1f7ff;--hero-glow:#cfbcff;--hero-edge:#d3c6f6;--track:#e6ebf5;--first-avatar:#ebe3ff;--first-text:#5534ad;--second-avatar:#dcf5ec;--on-accent:#fff;--notice:#4c3695;--error:#9d2440}
:root[data-theme=forest]{--bg:#0d1714;--panel:#14241f;--edge:#30483d;--muted:#aec4b8;--ink:#ebf9ef;--violet:#a9e7a6;--mint:#92d9ff;--surface:#101e19;--input:#0e1c17;--button:#20382d;--button-edge:#3b584b;--badge:#263e33;--badge-ink:#d1e7d8;--hero-a:#1b392c;--hero-b:#172721;--hero-glow:#315841;--hero-edge:#3c5c49;--track:#25392f;--first-avatar:#2b4a34;--first-text:#b8edb6;--second-avatar:#244252;--on-accent:#13271b;--notice:#c6edc9;--error:#ffadba}
body,.card,.btn,input,select,textarea{transition:background-color .25s,color .25s,border-color .25s}
.btn{background:var(--button);border-color:var(--button-edge)}
.primary,.logo{background:var(--violet);color:var(--on-accent);border-color:transparent}
input,select,textarea{background:var(--input);border-color:var(--button-edge)}
select{appearance:none;padding-right:28px;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-position:calc(100% - 14px) 50%,calc(100% - 9px) 50%;background-size:5px 5px;background-repeat:no-repeat}
#theme{font-size:14px}
.hero{position:relative;isolation:isolate;overflow:hidden;align-items:center;border-color:var(--hero-edge);background:radial-gradient(ellipse at 84% -5%,var(--hero-glow),transparent 66%),linear-gradient(120deg,var(--hero-a),var(--hero-b));min-height:156px}
.hero::before,.hero::after{content:'';position:absolute;z-index:-1;pointer-events:none;border:1px solid color-mix(in srgb,var(--violet) 38%,transparent);border-radius:36%;width:260px;height:104px;right:13%;top:11%;transform:rotate(-28deg);animation:drift 9s ease-in-out infinite alternate}
.hero::after{width:330px;height:146px;right:8%;top:4%;animation-delay:-4s}
@keyframes drift{to{transform:translate(14px,12px) rotate(-20deg)}}
.avatar{background:var(--first-avatar);color:var(--first-text)}.second .avatar{background:var(--second-avatar)}
.stats div{background:var(--surface)}.tag{background:var(--badge);color:var(--badge-ink)}
.bar,.track{background:var(--track)}.notice{color:var(--notice)}.danger,.error{color:var(--error)}
.empty{border-color:var(--edge)}dialog{background:var(--panel);border-color:var(--edge)}
dialog[open]{animation:pop .2s ease-out}
@keyframes pop{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
.timeline{margin-top:16px}.scale{display:flex;justify-content:space-between;margin:14px 0 4px 100px;color:var(--muted);font-size:12px}
.trackRow{display:grid;grid-template-columns:88px minmax(0,1fr);gap:12px;align-items:center;margin:8px 0;font-size:14px}
.trackRow>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.track{position:relative;min-height:20px;border-radius:5px;background-image:linear-gradient(90deg,var(--edge) 1px,transparent 1px);background-size:25% 100%;overflow:hidden}
.block{position:absolute;top:3px;height:14px;min-width:2px;border-radius:4px;opacity:.9;transform-origin:left;animation:grow .55s cubic-bezier(.2,.7,.25,1) both}
@keyframes grow{from{transform:scaleX(.05);opacity:.35}}
.sheet{overflow-x:auto;margin-top:10px}
table{width:100%;border-collapse:collapse;text-align:left;font-size:14px}
th,td{padding:10px 6px;border-bottom:1px solid var(--edge);vertical-align:middle}
th{color:var(--muted);font-weight:600}td:nth-child(2){min-width:100px;overflow-wrap:anywhere}
tr:last-child td{border-bottom:0}td input{height:17px;width:17px;accent-color:var(--violet)}
.clock{white-space:nowrap;font-variant-numeric:tabular-nums}
.textButton{border:0;background:none;color:var(--ink);font-weight:700;text-align:left;padding:0}
.textButton:hover{text-decoration:underline;text-underline-offset:3px}
.timeFields,.timeOptions{display:grid;grid-template-columns:1fr 1fr auto;gap:10px;align-items:end}
.timeOptions{grid-template-columns:1fr 1fr}
.elapsed{display:grid;min-width:64px;gap:3px;margin:11px 0;padding:4px 0;font-variant-numeric:tabular-nums}
@media(max-width:1020px){#logs{grid-template-columns:1fr}}
@media(max-width:700px){.hero{align-items:flex-start;min-height:0}.hero::before,.hero::after{right:-60px;top:12px}.scale{margin-left:72px}.trackRow{grid-template-columns:64px minmax(0,1fr);gap:8px}.top .row{gap:6px}.top .btn{padding:6px 8px}#theme{max-width:110px}}
@media(max-width:375px){.timeFields{grid-template-columns:1fr 1fr}.elapsed{grid-column:1/-1;margin:0;display:flex;gap:8px}.card{padding:12px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
.categoryStats{border-top:1px solid var(--edge);margin-top:16px;padding-top:12px}.categoryStats h4{font-size:14px;margin:0 0 8px;color:var(--muted);font-weight:600}.categoryLine+.categoryLine{margin-top:10px}.categoryValue{white-space:nowrap;font-variant-numeric:tabular-nums;font-size:14px}.categoryLine .bar{height:5px;margin:4px 0 0}.categoryLine .bar span{animation:grow .45s ease-out both;transform-origin:left}
</style></head><body>
<header><div class="top"><div class="brand"><span class="logo" aria-hidden="true">◫</span> Daypair</div><div class="row"><select id="theme" aria-label="Theme"><option value="midnight">Midnight</option><option value="paper">Daylight</option><option value="forest">Forest</option></select><button class="btn" id="inviteBtn" hidden>Copy invite</button></div></div></header>
<main class="shell"><div class="hero"><div><h1>Your day, together</h1><p class="muted">Log what you did. See how you both spent the day.</p></div><button class="btn primary" id="add" hidden>＋ Log activity</button></div>
<p id="status" class="notice" role="status"></p>
<form class="card setup" id="setup" hidden><h2 id="setupTitle">Create your workspace</h2><p class="muted sub" id="setupCopy">Set up a shared log for you and your friend.</p><label>Your name<input name="name" placeholder="Name shown to your friend" required maxlength="40" autocomplete="given-name"></label><button class="btn primary" id="setupSubmit">Create workspace</button></form><form id="restore" class="card setup" hidden><label>Already joined? Enter your recovery key<input name="key" type="password" autocomplete="off" required maxlength="64"></label><button class="btn">Open my workspace</button></form>
<div class="toolbar"><div><h2 id="dayLabel">Today</h2><p class="muted small" id="dateText"></p></div><div class="date"><button class="btn" id="prev" aria-label="Previous day">‹</button><input type="date" id="date" aria-label="Choose a date"><button class="btn" id="next" aria-label="Next day">›</button><button class="btn" id="today">Today</button></div></div>
<div id="summary" class="grid"></div><section id="timeline" class="card timeline" aria-label="Daily timeline"></section><h2 class="section">Activity log</h2><div class="grid" id="logs"></div></main>
<dialog id="recovery"><h2>Save your recovery key</h2><p class="muted sub">Keep this key private. Use it to open your workspace on another device or after clearing your browser.</p><label>Recovery key<input id="recoveryKey" readonly></label><div class="formActions"><button class="btn" id="copyRecovery">Copy key</button><button class="btn primary" id="closeRecovery">Done</button></div></dialog><dialog id="editor"><form id="activity"><div class="split"><h2 id="editTitle">Log activity</h2><button type="button" class="btn" id="close" aria-label="Close">×</button></div><label>Activity<input name="title" required maxlength="100" placeholder="e.g. Worked on a project"></label><div class="timeFields"><label>Start time<input name="start_time" type="time"></label><label>End time<input name="end_time" type="time"></label><div class="elapsed"><span class="small muted">Duration</span><strong id="elapsed">—</strong></div></div><p id="timeHint" class="muted small"></p>
<div class="timeOptions"><label>Category<select name="category">${categories.map(c=>'<option>'+c+'</option>').join('')}</select></label><label id="manualMinutes">Minutes (if untimed)<input name="minutes" type="number" min="0" max="1440" value="0"></label></div><label>Notes (optional)<textarea name="note" maxlength="500" rows="2"></textarea></label><label class="check"><input name="done" type="checkbox"> Completed</label><p class="error" id="editError" role="alert"></p><div class="formActions"><button class="btn danger" id="remove" type="button" hidden>Delete</button><button class="btn primary" id="save">Save activity</button></div></form></dialog>
<script>
const $=id=>document.getElementById(id);
const themes=['midnight','paper','forest'];
try{const saved=localStorage.getItem('daypair-theme');if(themes.includes(saved))$('theme').value=saved;}catch{}
document.documentElement.dataset.theme=$('theme').value;
$('theme').onchange=()=>{
  const theme=$('theme').value;
  const apply=()=>{document.documentElement.dataset.theme=theme;try{localStorage.setItem('daypair-theme',theme);}catch{}};
  if(document.startViewTransition&&!matchMedia('(prefers-reduced-motion: reduce)').matches)document.startViewTransition(apply);
  else apply();
};
const palette={Work:'#ac94ff',Study:'#70bdf9',Health:'#71e0b6',Personal:'#f6bc79',Rest:'#eda5d5'};
const dateKey=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const localDay=()=>dateKey(new Date());
const timeValue=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
const timeLabel=t=>new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'}).format(new Date(2000,0,1,Number(t.slice(0,2)),Number(t.slice(3))));
const validDate=d=>new Date(d+'T12:00:00');
const format=d=>new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'}).format(validDate(d));
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const duration=m=>m<60?m+'m':Math.floor(m/60)+'h'+(m%60?' '+m%60+'m':'');
let day=localDay(), state={pair:null,tasks:[]}, editing=null, sequence=0;
const standalone=document.documentElement.dataset.standalone==='1';
const invite=new URLSearchParams(location.hash.slice(1)).get('join');
$('date').value=day;
function report(message){$('status').textContent=message;}
async function request(body){
  const r=await fetch('/api'+(body?'':'?day='+day),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
  const data=await r.json();
  if(!r.ok)throw new Error(data.error);
  return data;
}
const dayMinutes=24*60;
const dayPercent=new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1});
const shareOfDay=minutes=>dayPercent.format(minutes/dayMinutes);
function dailyBreakdown(tasks){
  const minutesByCategory=new Map();
  for(const task of tasks)minutesByCategory.set(task.category,(minutesByCategory.get(task.category)||0)+task.minutes);
  const categories=Object.keys(palette).filter(category=>category==='Work'||category==='Study'||minutesByCategory.get(category)>0);
  return '<div class="categoryStats"><h4>Share of the 24-hour day</h4>'+categories.map(category=>{
    const minutes=minutesByCategory.get(category)||0;
    const width=Math.min(100,100*minutes/dayMinutes);
    return '<div class="categoryLine"><div class="split"><span class="key" style="--swatch:'+palette[category]+'">'+category+'</span><span class="categoryValue"><strong>'+duration(minutes)+'</strong> <span class="muted">· '+shareOfDay(minutes)+'</span></span></div><div class="bar" aria-hidden="true"><span style="width:'+width+'%;background:'+palette[category]+'"></span></div></div>';
  }).join('')+'</div>';
}
function render(){
  $('date').value=day;
  $('dayLabel').textContent=day===localDay()?'Today':'Daily history';
  $('dateText').textContent=format(day);
  const pair=state.pair;
  const demo=!pair && day===localDay();
  const names=pair?pair.names:['You','Your friend'];
  const sample=demo?[
    {slot:0,title:'Project deep work',category:'Work',start_time:'09:00',end_time:'11:00',minutes:120,done:1},{slot:0,title:'Read and take notes',category:'Study',start_time:'11:30',end_time:'12:15',minutes:45,done:1},{slot:0,title:'Evening walk',category:'Health',minutes:0,done:0},
    {slot:1,title:'Finish design review',category:'Work',start_time:'09:30',end_time:'11:00',minutes:90,done:1},{slot:1,title:'Gym session',category:'Health',start_time:'17:00',end_time:'17:50',minutes:50,done:1},{slot:1,title:'Plan tomorrow',category:'Personal',minutes:0,done:0}
  ]:state.tasks||[];
  drawTimeline(names,sample,demo);
  $('add').hidden=!pair;
  $('inviteBtn').hidden=!pair?.invite;
  for (const [target,isLog] of [['summary',false],['logs',true]]) {
    $(target).innerHTML=names.map((name,i)=>{
      const tasks=sample.filter(t=>t.slot===i), total=tasks.reduce((s,t)=>s+t.minutes,0), done=tasks.filter(t=>t.done).length;
      const heading='<div class="person"><span class="avatar">'+esc(name?.charAt(0)||'+')+'</span><h3>'+esc(name||'Friend hasn’t joined')+'</h3>'+(demo?'<span class="tag">Example</span>':pair?.slot===i?'<span class="tag">You</span>':'')+'</div>';
      const breakdown=isLog?'':dailyBreakdown(tasks);
      const body=isLog?(tasks.length?'<div class="sheet"><table><thead><tr><th scope="col"><span class="visually-hidden">Done</span></th><th scope="col">Activity</th><th scope="col">From</th><th scope="col">To</th><th scope="col">Time</th></tr></thead><tbody>'+tasks.map(t=>{
        const own=pair?.slot===i;
        const checkbox='<input type="checkbox" aria-label="Completed: '+esc(t.title)+'" '+(t.done?'checked ':'')+(own?'data-toggle="'+t.id+'"':'disabled')+'>';
        const title=own?'<button class="textButton" data-edit="'+t.id+'" aria-label="Edit '+esc(t.title)+'">'+esc(t.title)+'</button>':'<strong>'+esc(t.title)+'</strong>';
        return '<tr><td>'+checkbox+'</td><td>'+title+'<div class="muted small">'+esc(t.category)+(t.note?' · '+esc(t.note):'')+'</div></td><td class="clock">'+(t.start_time?timeLabel(t.start_time):'—')+'</td><td class="clock">'+(t.end_time?timeLabel(t.end_time)+(t.end_time<t.start_time?'<sup title="Next day"> +1</sup>':''):'—')+'</td><td class="clock">'+duration(t.minutes)+'</td></tr>';
      }).join('')+'</tbody></table></div>':'<div class="empty">No activities logged for this day.</div>'):
      '<div class="stats"><div><strong>'+duration(total)+'</strong><span class="muted small">Time logged</span></div><div><strong>'+done+'/'+tasks.length+'</strong><span class="muted small">Completed</span></div><div><strong>'+shareOfDay(total)+'</strong><span class="muted small">of 24 hours</span></div></div>'+breakdown;
      return '<article class="card '+(i?'second':'')+'">'+heading+body+'</article>';
    }).join('');
  }
}
function drawTimeline(names,tasks,demo){
  if(!$('timeline').hidden&&$('timeline').dataset.key===JSON.stringify([day,names,tasks,demo]))return;
  $('timeline').dataset.key=JSON.stringify([day,names,tasks,demo]);
  const tracked=tasks.filter(t=>t.start_time&&t.end_time);
  const labels='<div class="scale"><span>12 AM</span><span>6 AM</span><span>Noon</span><span>6 PM</span><span>12 AM</span></div>';
  $('timeline').innerHTML='<div class="split"><h2>Day timeline</h2>'+(demo?'<span class="tag">Example</span>':'')+'</div>'+(!tracked.length?'<p class="muted sub">Add start and end times to see your activities here.</p>':labels+names.map((name,i)=>{
    const blocks=tracked.filter(t=>t.slot===i).map(t=>{
      const start=timeValue(t.start_time);
      const length=Math.min(t.minutes,1440-start);
      const label=esc(t.title+' · '+timeLabel(t.start_time)+' to '+timeLabel(t.end_time)+(t.end_time<t.start_time?' next day':''));
      return '<span class="block" role="img" aria-label="'+label+'" title="'+label+'" style="left:'+100*start/1440+'%;width:'+100*length/1440+'%;background:'+palette[t.category]+'"></span>';
    }).join('');
    return '<div class="trackRow"><span>'+esc(name||'Your friend')+'</span><div class="track">'+blocks+'</div></div>';
  }).join(''));
}
async function load(){
  const ticket=++sequence;
  try{
    const next=await request();
    if(ticket!==sequence)return;
    if(JSON.stringify(state)===JSON.stringify(next)&&$('setup').hidden===!!next.pair)return;
    state=next;
    $('setup').hidden=!!state.pair;
    $('restore').hidden=!standalone||!!state.pair;
    if(!state.pair && !invite)$('setupTitle').textContent='What’s your name?';
    if(!state.pair && invite){
      $('setupTitle').textContent='What’s your name?';
      $('setupCopy').textContent='Enter your name to join the shared daily log.';
      $('setupSubmit').textContent='Join workspace';
    }
    render();
  }catch(e){if(ticket===sequence)report(e.message);}
}
function move(amount){const d=validDate(day);d.setDate(d.getDate()+amount);changeDay(dateKey(d));}
function changeDay(value){if(!value)return;day=value;state.tasks=[];render();load();}
$('prev').onclick=()=>move(-1);$('next').onclick=()=>move(1);$('today').onclick=()=>changeDay(localDay());$('date').onchange=e=>changeDay(e.target.value);
$('setup').onsubmit=async e=>{
  e.preventDefault();$('setupSubmit').disabled=true;
  try{
    const result=await request({action:invite?'join':'create',name:e.target.elements.name.value,invite});
    history.replaceState(null,'',location.pathname);
    report('Workspace ready.');
    if(result.key){$('recoveryKey').value=result.key;$('recovery').showModal();}
    await load();
  }
  catch(err){report(err.message);}finally{$('setupSubmit').disabled=false;}
};
$('restore').onsubmit=async e=>{
  e.preventDefault();
  const button=e.submitter;
  button.disabled=true;
  try{await request({action:'restore',key:e.target.elements.key.value});e.target.reset();report('Workspace opened.');await load();}
  catch(err){report(err.message);}finally{button.disabled=false;}
};
$('copyRecovery').onclick=async()=>{
  try{await navigator.clipboard.writeText($('recoveryKey').value);$('copyRecovery').textContent='Copied';}
  catch{$('recoveryKey').select();}
};
$('closeRecovery').onclick=()=>$('recovery').close();
$('recovery').addEventListener('close',()=>{$('recoveryKey').value='';});
$('inviteBtn').onclick=async()=>{
  const link=location.origin+'/#join='+state.pair.invite;
  try{await navigator.clipboard.writeText(link);report(standalone?'Invite link copied.':'Invite link copied. Your friend also needs Site access.');}
  catch{window.prompt('Copy this invite link',link);}
};
const form=$('activity');
function updateDuration(){
  const start=form.elements.start_time.value,end=form.elements.end_time.value;
  const timed=Boolean(start||end);
  $('manualMinutes').hidden=timed;
  form.elements.minutes.disabled=timed;
  $('elapsed').textContent=start&&end&&start!==end?duration((timeValue(end)-timeValue(start)+1440)%1440):'—';
  $('timeHint').textContent=start&&end&&end<start?'Ends the next day. Time is logged on the start date.':start&&end&&start===end?'Choose a different end time.':'Start and end times are optional.';
}
form.addEventListener('input',event=>{if(['start_time','end_time'].includes(event.target.name))updateDuration();});
function open(task){
  editing=task||null;form.reset();
  $('editTitle').textContent=task?'Edit activity':'Log activity';
  $('editError').textContent='';$('remove').hidden=!task;
  if(task){for(const field of ['title','category','minutes','note','start_time','end_time'])form.elements[field].value=task[field]??'';form.elements.done.checked=!!task.done;}
  updateDuration();$('editor').showModal();form.elements.title.focus();
}
$('add').onclick=()=>open();$('close').onclick=()=>$('editor').close();
$('logs').onclick=e=>{const id=e.target.dataset.edit;if(id)open(state.tasks.find(t=>t.id===id));};
$('logs').onchange=async e=>{
  const id=e.target.dataset.toggle;if(!id)return;
  const done=e.target.checked;e.target.disabled=true;
  try{await request({action:'toggle',id,done});await load();}catch(err){e.target.checked=!done;e.target.disabled=false;report(err.message);}
};
async function save(body){
  $('save').disabled=true;$('remove').disabled=true;$('editError').textContent='';
  try{await request(body);$('editor').close();report(body.action==='delete'?'Activity deleted.':'Activity saved.');await load();}
  catch(err){$('editError').textContent=err.message;}
  finally{$('save').disabled=false;$('remove').disabled=false;}
}
form.onsubmit=e=>{e.preventDefault();const values=Object.fromEntries(new FormData(form));save({...values,action:'save',day,id:editing?.id,minutes:Number(values.minutes||0),done:form.elements.done.checked});};
$('remove').onclick=()=>{if(editing&&confirm('Delete this activity?'))save({action:'delete',id:editing.id});};
render();load();
setInterval(()=>{if(document.visibilityState==='visible'&&state.pair&&!$('editor').open)load();},30000);
</script></body></html>`;
