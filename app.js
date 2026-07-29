'use strict';

const VERSION = '0.2.2';
const DB_NAME = 'cnc-planner-db';
const DB_VERSION = 1;
let db;
let machines = [];
let jobs = [];
let editingPhotos = [];

const $ = sel => document.querySelector(sel);
const boards = $('#boards');
const searchInput = $('#searchInput');

function uid(prefix='id'){ return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
function nowIso(){ return new Date().toISOString(); }
function escapeHtml(value=''){ return String(value).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function formatDate(value){ if(!value)return '—'; const d=new Date(value.length===10?`${value}T00:00:00`:value); return Number.isNaN(d.getTime())?value:d.toLocaleString('cs-CZ',{dateStyle:'short',timeStyle:value.length===10?undefined:'short'}); }

function openDb(){ return new Promise((resolve,reject)=>{ const req=indexedDB.open(DB_NAME,DB_VERSION); req.onupgradeneeded=()=>{ const d=req.result; if(!d.objectStoreNames.contains('machines'))d.createObjectStore('machines',{keyPath:'id'}); if(!d.objectStoreNames.contains('jobs'))d.createObjectStore('jobs',{keyPath:'id'}); }; req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error); }); }
function tx(store,mode='readonly'){ return db.transaction(store,mode).objectStore(store); }
function getAll(store){ return new Promise((resolve,reject)=>{ const r=tx(store).getAll(); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); }); }
function put(store,value){ return new Promise((resolve,reject)=>{ const r=tx(store,'readwrite').put(value); r.onsuccess=()=>resolve(value); r.onerror=()=>reject(r.error); }); }
function remove(store,key){ return new Promise((resolve,reject)=>{ const r=tx(store,'readwrite').delete(key); r.onsuccess=()=>resolve(); r.onerror=()=>reject(r.error); }); }

async function seed(){ const existing=await getAll('machines'); if(existing.length)return; await put('machines',{id:uid('machine'),name:'Soustruh 1',order:0}); await put('machines',{id:uid('machine'),name:'Frézka 1',order:1}); }

function activeJobs(){ return jobs.filter(j=>(j.lifecycle||'active')==='active'); }
function completedJobs(){ return jobs.filter(j=>j.lifecycle==='completed').sort((a,b)=>(b.completedAt||'').localeCompare(a.completedAt||'')); }
function cooperationJobs(){ return jobs.filter(j=>j.lifecycle==='cooperation').sort((a,b)=>(b.cooperationStartedAt||'').localeCompare(a.cooperationStartedAt||'')); }
function jobsForMachine(machineId){ return activeJobs().filter(j=>j.machineId===machineId).sort((a,b)=>(a.order??0)-(b.order??0)); }
function machineName(id){ return machines.find(m=>m.id===id)?.name||'—'; }
function historyOf(job){ return Array.isArray(job.history)?job.history:[]; }
function addHistory(job,type,label,details=''){ job.history=[...historyOf(job),{id:uid('event'),type,label,details,at:nowIso()}]; }

async function migrateLegacyData(){
  let changed=false;
  for(const j of jobs){
    if(!j.lifecycle){j.lifecycle='active';changed=true;}
    if(!j.rootJobId){j.rootJobId=j.id;changed=true;}
    if(!j.operationLabel){j.operationLabel='Výroba';changed=true;}
    if(!Array.isArray(j.history)){j.history=[];changed=true;}
    if(j.lifecycle==='active'&&!['in_progress','ready','blocked'].includes(j.status)){j.status='ready';changed=true;}
  }
  if(changed) for(const j of jobs) await put('jobs',j);
}

async function loadData(){ machines=(await getAll('machines')).sort((a,b)=>a.order-b.order); jobs=await getAll('jobs'); await migrateLegacyData(); jobs=await getAll('jobs'); render(); }

function render(){
  const q=searchInput.value.trim().toLowerCase(); boards.innerHTML='';
  for(const machine of machines){
    const all=jobsForMachine(machine.id); const visible=q?all.filter(j=>j.drawingNumber.toLowerCase().includes(q)):all;
    const board=document.createElement('section'); board.className='machine-board'; board.innerHTML=`<div class="machine-head"><h2>${escapeHtml(machine.name)}</h2><span class="machine-count">${all.length} položek</span></div><div class="job-list"></div>`;
    const list=board.querySelector('.job-list');
    if(!visible.length)list.innerHTML=`<div class="empty">${q?'Žádná shoda':'Fronta je prázdná'}</div>`;
    else visible.forEach(job=>{ const idx=all.findIndex(x=>x.id===job.id); list.appendChild(makeJobCard(job,idx)); });
    boards.appendChild(board);
  }
}

function makeJobCard(job,index){
  const node=$('#jobTemplate').content.firstElementChild.cloneNode(true); node.dataset.jobId=job.id;
  node.querySelector('.priority').textContent=index+1; node.querySelector('.drawing').textContent=job.drawingNumber;
  const status=job.status||'ready'; node.querySelector('.status-dot').classList.add(status);
  const details=[]; if(job.operationLabel)details.push(job.operationLabel); if(job.dueDate)details.push(`Termín ${formatDate(job.dueDate)}`); if(job.note)details.push(job.note.length>42?`${job.note.slice(0,42)}…`:job.note); if(job.photos?.length)details.push(`📷 ${job.photos.length}`);
  node.querySelector('.job-meta').textContent=details.join(' · ');
  node.querySelector('.job-main').addEventListener('click',()=>openJobView(job));
  node.querySelector('.move-up').addEventListener('click',e=>{e.stopPropagation();moveJob(job.id,-1);});
  node.querySelector('.move-down').addEventListener('click',e=>{e.stopPropagation();moveJob(job.id,1);});
  return node;
}

async function moveJob(jobId,delta){ const job=jobs.find(j=>j.id===jobId); if(!job)return; const list=jobsForMachine(job.machineId); const i=list.findIndex(j=>j.id===jobId); const t=i+delta; if(t<0||t>=list.length)return; [list[i],list[t]]=[list[t],list[i]]; await persistOrder(job.machineId,list,true); }
async function persistOrder(machineId,list,preserveStatus=false){
  for(let i=0;i<list.length;i++){ list[i].machineId=machineId; list[i].order=i; if(!preserveStatus){ if(i===0&&list[i].status!=='blocked')list[i].status='in_progress'; else if(i>0&&list[i].status==='in_progress')list[i].status='ready'; } await put('jobs',list[i]); }
  await loadData();
}
async function normalizeMachine(machineId){ const list=jobsForMachine(machineId); for(let i=0;i<list.length;i++){list[i].order=i;await put('jobs',list[i]);} }

function populateMachineSelect(selector,selected){ const s=$(selector); s.innerHTML=machines.map(m=>`<option value="${m.id}" ${m.id===selected?'selected':''}>${escapeHtml(m.name)}</option>`).join(''); }

function openJobEditor(job=null){
  $('#jobForm').reset(); editingPhotos=job?.photos?[...job.photos]:[]; $('#jobId').value=job?.id||''; $('#jobDialogTitle').textContent=job?'Upravit výkres':'Nový výkres'; $('#drawingNumber').value=job?.drawingNumber||''; populateMachineSelect('#machineSelect',job?.machineId||machines[0]?.id); $('#operationLabel').value=job?.operationLabel||'Výroba'; $('#dueDate').value=job?.dueDate||''; $('#statusSelect').value=(job?.status==='blocked')?'blocked':'ready'; $('#note').value=job?.note||''; $('#deleteJobBtn').classList.toggle('hidden',!job); renderPhotos(); $('#jobDialog').showModal();
}

function statusText(status){ return status==='in_progress'?'🟢 Vyrábí se':status==='blocked'?'🔴 Něco chybí':'🟠 Připraveno'; }
function renderHistory(job,selector){ const wrap=$(selector); const hist=historyOf(job).slice().reverse(); wrap.innerHTML=hist.length?hist.map(h=>`<div class="history-item"><strong>${escapeHtml(h.label)}</strong><span>${formatDate(h.at)}</span>${h.details?`<p>${escapeHtml(h.details)}</p>`:''}</div>`).join(''):'<div class="empty compact">Bez historie</div>'; }
function renderViewPhotos(job,selector){ const wrap=$(selector); wrap.innerHTML=''; if(!job.photos?.length){wrap.innerHTML='<div class="empty compact">Bez fotografie</div>';return;} job.photos.forEach((src,i)=>{ const b=document.createElement('button');b.type='button';b.className='view-photo';b.innerHTML=`<img src="${src}" alt="Fotografie ${i+1}">`;b.onclick=()=>openPhotoLightbox(src,`${job.drawingNumber} – fotografie ${i+1}`);wrap.appendChild(b);}); }

function openJobView(job){ $('#viewDrawingNumber').textContent=job.drawingNumber; $('#viewMachine').textContent=machineName(job.machineId); $('#viewOperation').textContent=job.operationLabel||'Výroba'; $('#viewDueDate').textContent=job.dueDate?formatDate(job.dueDate):'Bez termínu'; $('#viewStatus').textContent=statusText(job.status); $('#viewNote').textContent=job.note||'Bez poznámky'; renderViewPhotos(job,'#viewPhotos'); renderHistory(job,'#viewHistory'); $('#editFromViewBtn').onclick=()=>{$('#jobViewDialog').close();openJobEditor(job);}; $('#completeJobBtn').onclick=()=>completeJob(job.id); $('#jobViewDialog').showModal(); }
function openPhotoLightbox(src,alt='Fotografie'){ $('#lightboxImage').src=src; $('#lightboxImage').alt=alt; $('#photoLightbox').showModal(); }

function renderPhotos(){ const w=$('#photoPreview');w.innerHTML='';editingPhotos.forEach((src,i)=>{const d=document.createElement('div');d.className='photo-item';d.innerHTML=`<img src="${src}" alt="Fotografie"><button type="button">×</button>`;d.querySelector('img').onclick=()=>openPhotoLightbox(src);d.querySelector('button').onclick=()=>{editingPhotos.splice(i,1);renderPhotos();};w.appendChild(d);}); }
async function resizeImage(file){ const data=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=rej;r.readAsDataURL(file);}); const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=data;}); const max=1400,scale=Math.min(1,max/Math.max(img.width,img.height)); const c=document.createElement('canvas');c.width=Math.round(img.width*scale);c.height=Math.round(img.height*scale);c.getContext('2d').drawImage(img,0,0,c.width,c.height);return c.toDataURL('image/jpeg',.78); }
$('#photos').addEventListener('change',async e=>{const available=Math.max(0,3-editingPhotos.length);for(const f of [...e.target.files].slice(0,available))editingPhotos.push(await resizeImage(f));e.target.value='';renderPhotos();});

$('#jobForm').addEventListener('submit',async e=>{
  e.preventDefault(); const id=$('#jobId').value; const old=jobs.find(j=>j.id===id); const machineId=$('#machineSelect').value; const isNew=!old; const selectedStatus=$('#statusSelect').value==='blocked'?'blocked':'ready';
  const job={...(old||{}),id:id||uid('job'),drawingNumber:$('#drawingNumber').value.trim(),machineId,operationLabel:$('#operationLabel').value.trim()||'Výroba',dueDate:$('#dueDate').value,status:selectedStatus,note:$('#note').value.trim(),photos:editingPhotos,lifecycle:'active',rootJobId:old?.rootJobId||id||undefined,parentJobId:old?.parentJobId||null,history:historyOf(old||{}),order:old&&old.machineId===machineId?old.order:jobsForMachine(machineId).length,updatedAt:nowIso()};
  if(!job.rootJobId)job.rootJobId=job.id;
  if(isNew)addHistory(job,'created','Výkres vytvořen',`${machineName(machineId)} · ${job.operationLabel}`);
  else { addHistory(job,'edited','Výkres upraven'); if(old.status!==selectedStatus)addHistory(job,'status',selectedStatus==='ready'?'Stav změněn na Připraveno':'Stav změněn na Něco chybí'); }
  await put('jobs',job);
  const saved=await new Promise((resolve,reject)=>{const r=tx('jobs').get(job.id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  if(!saved||saved.status!==selectedStatus){alert('Stav se nepodařilo uložit. Zkuste aplikaci zavřít a znovu otevřít.');return;}
  $('#jobDialog').close(); if(old&&old.machineId!==machineId)await normalizeMachine(old.machineId); await normalizeMachine(machineId); await loadData();
});

$('#deleteJobBtn').addEventListener('click',async()=>{const id=$('#jobId').value;if(!id||!confirm('Opravdu smazat tento aktivní výkres?'))return;const job=jobs.find(j=>j.id===id);await remove('jobs',id);$('#jobDialog').close();await normalizeMachine(job.machineId);await loadData();});

async function completeJob(id){
  const job=jobs.find(j=>j.id===id); if(!job)return; if(!confirm(`Označit výkres ${job.drawingNumber} jako vyrobený?`))return;
  const machineId=job.machineId; job.lifecycle='completed'; job.completedAt=nowIso(); job.completedMachineId=machineId; job.completedMachineName=machineName(machineId); job.status='completed'; addHistory(job,'completed','Výroba dokončena',`${job.completedMachineName} · ${job.operationLabel||'Výroba'}`); await put('jobs',job);
  let remaining=jobsForMachine(machineId).filter(j=>j.id!==id);
  const nextReady=remaining.find(j=>j.status==='ready');
  if(nextReady){ remaining=[nextReady,...remaining.filter(j=>j.id!==nextReady.id)]; }
  for(let i=0;i<remaining.length;i++){ remaining[i].order=i; if(i===0&&remaining[i].status!=='blocked')remaining[i].status='in_progress'; else if(i>0&&remaining[i].status==='in_progress')remaining[i].status='ready'; await put('jobs',remaining[i]); }
  $('#jobViewDialog').close(); await loadData();
}

function renderCompleted(){ const q=$('#completedSearch').value.trim().toLowerCase(); const list=completedJobs().filter(j=>j.drawingNumber.toLowerCase().includes(q)); $('#completedList').innerHTML=list.length?list.map(j=>`<button class="archive-card" data-id="${j.id}"><strong>${escapeHtml(j.drawingNumber)}</strong><span>${escapeHtml(j.completedMachineName||machineName(j.completedMachineId))}</span><small>${escapeHtml(j.operationLabel||'Výroba')} · ${formatDate(j.completedAt)}</small></button>`).join(''):'<div class="empty">Žádná hotová výroba</div>'; $('#completedList').querySelectorAll('[data-id]').forEach(b=>b.onclick=()=>openCompletedView(b.dataset.id)); }
function openCompletedView(id){ const j=jobs.find(x=>x.id===id);if(!j)return;$('#completedDrawing').textContent=j.drawingNumber;$('#completedMachine').textContent=j.completedMachineName||machineName(j.completedMachineId);$('#completedOperation').textContent=j.operationLabel||'Výroba';$('#completedAt').textContent=formatDate(j.completedAt);$('#completedNote').textContent=j.note||'Bez poznámky';renderViewPhotos(j,'#completedPhotos');renderHistory(j,'#completedHistory');$('#nextStepBtn').onclick=()=>openNextStep(j);$('#completedViewDialog').showModal(); }
function openNextStep(j){ $('#nextStepForm').reset();$('#nextSourceId').value=j.id;populateMachineSelect('#nextMachine',j.completedMachineId||machines[0]?.id);$('#nextLabel').value='';$('#nextNote').value='';toggleNextType();$('#completedViewDialog').close();$('#nextStepDialog').showModal(); }
function toggleNextType(){ $('#nextMachineWrap').classList.toggle('hidden',$('#nextType').value==='cooperation'); }
$('#nextType').addEventListener('change',toggleNextType);
$('#nextStepForm').addEventListener('submit',async e=>{
  e.preventDefault(); const source=jobs.find(j=>j.id===$('#nextSourceId').value); if(!source)return; const type=$('#nextType').value,label=$('#nextLabel').value.trim(),note=$('#nextNote').value.trim(); if(!label)return;
  if(type==='cooperation'){
    const coop={...source,id:uid('job'),parentJobId:source.id,rootJobId:source.rootJobId||source.id,lifecycle:'cooperation',status:'cooperation',machineId:null,order:0,operationLabel:label,cooperationStartedAt:nowIso(),cooperationNote:note,completedAt:null,completedMachineId:null,completedMachineName:null,history:[...historyOf(source)]}; addHistory(coop,'cooperation','Předáno na kooperaci',label+(note?` · ${note}`:'')); await put('jobs',coop);
  }else{
    const machineId=$('#nextMachine').value; const active={...source,id:uid('job'),parentJobId:source.id,rootJobId:source.rootJobId||source.id,lifecycle:'active',status:'blocked',machineId,order:jobsForMachine(machineId).length,operationLabel:label,note:note||source.note,completedAt:null,completedMachineId:null,completedMachineName:null,history:[...historyOf(source)]}; addHistory(active,type==='repair'?'repair':'operation',type==='repair'?'Vráceno jako oprava':'Založena další operace',`${machineName(machineId)} · ${label}`); await put('jobs',active);
  }
  $('#nextStepDialog').close(); await loadData(); renderCompleted();
});

function renderCooperations(){ const q=$('#cooperationSearch').value.trim().toLowerCase();const list=cooperationJobs().filter(j=>j.drawingNumber.toLowerCase().includes(q));$('#cooperationList').innerHTML=list.length?list.map(j=>`<button class="archive-card" data-id="${j.id}"><strong>${escapeHtml(j.drawingNumber)}</strong><span>${escapeHtml(j.operationLabel||'Kooperace')}</span><small>Od ${formatDate(j.cooperationStartedAt)}</small></button>`).join(''):'<div class="empty">Žádná aktivní kooperace</div>';$('#cooperationList').querySelectorAll('[data-id]').forEach(b=>b.onclick=()=>openCoopView(b.dataset.id)); }
function toggleFinishCoopAction(){
  const finish=$('#finishCoopAction').value==='finish';
  $('#finishCoopContinueFields').classList.toggle('hidden',finish);
  $('#finishCoopLabel').required=!finish;
  $('#finishCoopHint').textContent=finish?'Výkres se po dokončení kooperace uloží do Hotové výroby.':'Po pokračování se výkres vloží na konec fronty zvoleného pracoviště jako červený.';
  $('#finishCoopSubmit').textContent=finish?'Ukončit výrobu':'Zařadit do fronty';
}
$('#finishCoopAction').addEventListener('change',toggleFinishCoopAction);
function openCoopView(id){const j=jobs.find(x=>x.id===id);if(!j)return;$('#coopDrawing').textContent=j.drawingNumber;$('#coopType').textContent=j.operationLabel||'Kooperace';$('#coopStarted').textContent=formatDate(j.cooperationStartedAt);$('#coopNote').textContent=j.cooperationNote||j.note||'Bez poznámky';renderHistory(j,'#coopHistory');$('#finishCoopBtn').onclick=()=>{populateMachineSelect('#finishCoopMachine',machines[0]?.id);$('#finishCoopId').value=j.id;$('#finishCoopAction').value='continue';$('#finishCoopLabel').value='';$('#finishCoopNote').value='';toggleFinishCoopAction();$('#cooperationViewDialog').close();$('#finishCoopDialog').showModal();};$('#cooperationViewDialog').showModal();}
$('#finishCoopForm').addEventListener('submit',async e=>{
  e.preventDefault(); const source=jobs.find(j=>j.id===$('#finishCoopId').value); if(!source)return;
  const action=$('#finishCoopAction').value, note=$('#finishCoopNote').value.trim();
  source.lifecycle='completed'; source.cooperationCompletedAt=nowIso(); source.completedAt=source.cooperationCompletedAt; source.completedMachineId=null; source.completedMachineName='Kooperace'; source.status='completed';
  if(note) source.note=note;
  addHistory(source,'cooperation_done','Kooperace dokončena',source.operationLabel||'Kooperace');
  if(action==='finish') addHistory(source,'completed','Výroba ukončena po kooperaci',source.operationLabel||'Kooperace');
  await put('jobs',source);
  if(action==='continue'){
    const machineId=$('#finishCoopMachine').value, label=$('#finishCoopLabel').value.trim(); if(!label)return;
    const active={...source,id:uid('job'),parentJobId:source.id,rootJobId:source.rootJobId||source.id,lifecycle:'active',status:'blocked',machineId,order:jobsForMachine(machineId).length,operationLabel:label,note:note||source.note,completedAt:null,completedMachineId:null,completedMachineName:null,cooperationStartedAt:null,cooperationCompletedAt:null,history:[...historyOf(source)]};
    addHistory(active,'operation','Pokračování po kooperaci',`${machineName(machineId)} · ${label}`); await put('jobs',active);
  }
  $('#finishCoopDialog').close(); await loadData(); renderCooperations(); renderCompleted();
});

function renderMachineList(){const w=$('#machineList');w.innerHTML='';machines.forEach(m=>{const r=document.createElement('div');r.className='machine-row';r.innerHTML=`<input value="${escapeHtml(m.name)}"><button type="button" class="danger">Smazat</button>`;r.querySelector('input').onchange=async e=>{const n=e.target.value.trim();if(!n){e.target.value=m.name;return;}m.name=n;await put('machines',m);await loadData();renderMachineList();};r.querySelector('button').onclick=async()=>{if(jobsForMachine(m.id).length)return alert('Pracoviště obsahuje aktivní výkresy.');if(machines.length<=1)return alert('Musí zůstat alespoň jedno pracoviště.');if(!confirm(`Smazat pracoviště „${m.name}“?`))return;await remove('machines',m.id);await loadData();renderMachineList();};w.appendChild(r);});}
$('#addMachineBtn').onclick=async()=>{const i=$('#newMachineName'),name=i.value.trim();if(!name)return;await put('machines',{id:uid('machine'),name,order:machines.length});i.value='';await loadData();renderMachineList();};

$('#machinesBtn').onclick=()=>{renderMachineList();$('#machinesDialog').showModal();};
$('#addJobBtn').onclick=()=>openJobEditor(); searchInput.addEventListener('input',render);
$('#completedBtn').onclick=()=>{renderCompleted();$('#completedDialog').showModal();}; $('#completedSearch').addEventListener('input',renderCompleted);
$('#cooperationBtn').onclick=()=>{renderCooperations();$('#cooperationDialog').showModal();}; $('#cooperationSearch').addEventListener('input',renderCooperations);
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>document.getElementById(b.dataset.close).close()));

function updateNetworkUi(){ $('#offlineBanner').classList.toggle('hidden',navigator.onLine); }
window.addEventListener('online',updateNetworkUi);window.addEventListener('offline',updateNetworkUi);
async function showDiagnostics(){const sw='serviceWorker'in navigator?await navigator.serviceWorker.getRegistration():null;const controlled=!!navigator.serviceWorker?.controller;const rows=[['Internet',navigator.onLine?'Připojen':'Odpojen – offline',navigator.onLine],['Service Worker',controlled?'Aktivní – stránka je řízena':sw?.active?'Aktivní, ale stránku zatím neřídí':'Neaktivní',controlled],['Offline obnovení',controlled?'Připraveno':'Ještě není připraveno',controlled],['Lokální databáze',db?'IndexedDB aktivní':'Chyba',!!db],['Pracoviště',String(machines.length),true],['Aktivní výkresy',String(activeJobs().length),true],['Hotové záznamy',String(completedJobs().length),true],['Kooperace',String(cooperationJobs().length),true],['Verze',VERSION,true]];$('#diagnosticsContent').innerHTML=rows.map(([a,b,ok])=>`<div class="diag-row"><span>${a}</span><strong class="${ok?'ok':'warn'}">${b}</strong></div>`).join('');$('#diagnosticsDialog').showModal();}
$('#diagnosticsBtn').onclick=showDiagnostics;
$('#exportBtn').onclick=()=>{const payload={app:'CNC Planner',version:VERSION,exportedAt:nowIso(),machines,jobs};const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`CNCPlanner_zaloha_${new Date().toISOString().slice(0,10)}.json`;a.click();URL.revokeObjectURL(a.href);};
$('#importInput').addEventListener('change',async e=>{const f=e.target.files[0];if(!f)return;try{const data=JSON.parse(await f.text());if(!Array.isArray(data.machines)||!Array.isArray(data.jobs))throw new Error('Neplatná záloha');if(!confirm('Import nahradí současná data. Pokračovat?'))return;const t=db.transaction(['machines','jobs'],'readwrite');t.objectStore('machines').clear();t.objectStore('jobs').clear();data.machines.forEach(x=>t.objectStore('machines').put(x));data.jobs.forEach(x=>t.objectStore('jobs').put(x));await new Promise((res,rej)=>{t.oncomplete=res;t.onerror=()=>rej(t.error);});$('#diagnosticsDialog').close();await loadData();alert('Záloha byla importována.');}catch(err){alert(`Import se nezdařil: ${err.message}`);}e.target.value='';});

async function registerServiceWorker(){if(!('serviceWorker'in navigator))return;try{const swUrl=new URL('sw.js',document.baseURI),scopeUrl=new URL('./',document.baseURI);const registration=await navigator.serviceWorker.register(swUrl.href,{scope:scopeUrl.pathname,updateViaCache:'none'});if(navigator.onLine)await registration.update();await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller&&!sessionStorage.getItem('cnc-sw-reload')){sessionStorage.setItem('cnc-sw-reload','1');await new Promise(resolve=>{const timer=setTimeout(resolve,1800);navigator.serviceWorker.addEventListener('controllerchange',()=>{clearTimeout(timer);resolve();},{once:true});});location.reload();return;}if(navigator.serviceWorker.controller)sessionStorage.removeItem('cnc-sw-reload');}catch(err){console.error('Service worker registration failed',err);}}
async function init(){ $('#version').textContent=`v${VERSION}`;updateNetworkUi();db=await openDb();await seed();machines=(await getAll('machines')).sort((a,b)=>a.order-b.order);jobs=await getAll('jobs');await migrateLegacyData();await loadData();await registerServiceWorker(); }
init().catch(err=>{console.error(err);boards.innerHTML=`<div class="empty">Aplikaci se nepodařilo spustit: ${escapeHtml(err.message)}</div>`;});
