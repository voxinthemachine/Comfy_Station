import {mountCharacters,openQuickSceneFromRun,selectCharacterForQuickScene} from './characters.js';
import {mountCharacterRoster,openCharacterWizard} from './character-roster.js';
import {mountCreatorCharacterStudio,mountCreatorFreeform,selectCreatorCharacter,openCreatorSceneFromRun,openCreatorFreeformDraft} from './creator-studio.js';
import {extractFreeformDraft} from './creator-prompt.mjs';
import {modelView,mountModels,setWorkspaceClient} from './models.js';
import {preferences,bindPreferences,pollAlerts,getUiMode,setUiMode,defaultPageForMode,isPowerOnlyPage,mapPageForMode} from './preferences.mjs';
import {monitorView,mountMonitor} from './monitor.js';
import {mountLibrary,libraryView,openLatest,openLibrary,openLibraryCollection} from './library.js';
import {studioValues,comparisonFolder,sendInOrder} from './recipe.mjs';
import {mountStudio,useSettings,chooseModel,openComparisonSet} from './studio.js';
import {filterJobs,validateWorkflow,normalizeEndpoint,checkPortable,safeFilename} from './core.mjs';
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const icons={grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',spark:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/><path d="m20 2 .5 1.5L22 4l-1.5.5L20 6l-.5-1.5L18 4l1.5-.5Z"/>',jobs:'<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2v4m8-4v4M8 11h8M8 16h5"/>',image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 6"/>',check:'<path d="m8 12 3 3 5-6"/><rect x="3" y="3" width="18" height="18" rx="3"/>',workflow:'<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><path d="M6 9v6m3-9h5a4 4 0 0 1 4 4v5M9 18h6"/>',link:'<path d="m10 13 4-4m-6 6-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 2 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 1) scale(.9)"/>',help:'<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4m.1 3h.1"/>',settings:'<path d="m9 3-1 3-3 1-2 3 2 3v4l3 1 2 3 3-1 3 1 2-3 3-1v-4l2-3-2-3-3-1-1-3z"/><circle cx="12" cy="12" r="3"/>',code:'<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/>',desktop:'<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4M6 7h12"/>',laptop:'<path d="M5 17V5h14v12M2 17h20l-2 3H4z"/>',plus:'<path d="M12 5v14M5 12h14"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',download:'<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',upload:'<path d="M12 16V4m-4 4 4-4 4 4M4 16v5h16v-5"/>',refresh:'<path d="M20 7v5h-5M4 17v-5h5m-4-4a8 8 0 0 1 13-3l2 3M4 16l2 3a8 8 0 0 0 13-3"/>',shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/>',folder:'<path d="M3 7V4h6l3 3h9v13H3z"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',heart:'<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>'};
const ico=(name)=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.grid}</svg>`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let generationDraft={};
const LEGACY_KEYS=['comfy-station-v1','station-presets-v1','station-prompt-pairs-v1','station-pinned-checkpoints-v1'];
const LEGACY_DEFAULT_PREFIX='station-model-default:';
const defaults={desktop:'GPU host',os:'Linux',gpu:'NVIDIA GPU',vram:'',cpu:'',laptop:'Client machine',endpoint:'',host:'',user:'',root:'/path/to/ComfyUI',output:'/path/to/ComfyUI/output',models:'/path/to/ComfyUI/models',port:'8188',notes:'Start with batch size 1. Benchmark each checkpoint and workflow before increasing resolution. Record custom-node versions alongside the workflow.'};
let workspaceState={schema:'comfy-station-v2',settings:{...defaults},checks:{},presets:[],prompts:[],pins:[],modelDefaults:{},workflows:[],plans:[],comparisons:[]};
let desktopJobs=[],unsentLocalJobs=[],storageError='',workspaceLoaded=false;
const emptyWorkspaceState=()=>({schema:'comfy-station-v2',settings:{...defaults},checks:{},presets:[],prompts:[],pins:[],modelDefaults:{},workflows:[],plans:[],comparisons:[]});
let authState={remoteAccessEnabled:false,isRemote:false,authRequired:false,authenticated:false,authMode:'session',tailscaleUserAllowed:false,tailscaleUser:null,session:null};
let authChecked=false,authNotice='',activeSessions=[],sessionsError='',sessionsLoading=false;
const authLocked=()=>!authChecked||(authState.authRequired&&!authState.authenticated);
let connected='',connectionText='Checking connection…',busy=false,jobFilter='All',helpSearch='';
const pageNames={create:'Create',activity:'Queue',characters:'Characters',overview:'Overview',studio:'New generation',generate:'API JSON',jobs:'Jobs',gallery:'Image gallery',setup:'Setup checklist',connections:'Connections & access',models:'Model library',workflows:'Workflows',troubleshooting:'Troubleshooting',settings:'Workspace settings'};
let uiMode=getUiMode();
let createMode='character';
const initialHash=location.hash.slice(1);
let page=Object.hasOwn(pageNames,initialHash)?initialHash:defaultPageForMode(uiMode);
const checks=[['inventory','Review the existing installation','Check the running comfyui service, launch arguments, and current paths.'],['gpu','Verify GPU and CUDA access','Confirm NVIDIA and PyTorch both detect the GPU.'],['baseline','Complete a local generation','Run a small batch on the GPU host and keep its settings.'],['access','Connect from the client','Choose SSH, a trusted LAN, or private VPN access.'],['workflow','Export an API workflow','Save the API-format JSON and record required models / nodes.'],['retrieve','Retrieve your first output','Download an original image and confirm the host copy remains.'],['restart','Check restart and recovery','Restart the service and verify paths, access, and history.']];
function allJobs(){
 const liveIds=new Set(desktopJobs.map(j=>j.id));
 return [...desktopJobs,...unsentLocalJobs.filter(j=>!liveIds.has(j.id)),...workspaceState.plans].sort((a,b)=>(b.created||'').localeCompare(a.created||''));
}
function toast(s){$('#toast').textContent=s;$('#toast').style.display='block';clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').style.display='none',6500)}
const btn=(label,action,kind='',icon='')=>`<button type="button" class="${kind}" data-action="${action}">${icon?ico(icon):''}${label}</button>`;
const nav=(key,icon,label)=>`<button class="nav-item ${page===key?'active':''}" data-nav="${key}" ${page===key?'aria-current="page"':''}>${ico(icon)}<span>${label}</span>${(key==='jobs'||key==='activity')?'<span class="nav-count" id="active-count"></span>':''}</button>`;
const header=(title,sub,action='')=>`<div class="page-head"><div><h1>${title}</h1><p>${sub}</p></div>${action}</div>`;
const empty=(icon,title,copy,action='')=>`<div class="empty"><span class="empty-icon">${ico(icon)}</span><h3>${title}</h3><p>${copy}</p>${action}</div>`;
async function station(path,options={}){
 const r=await fetch('/api/'+path,{signal:AbortSignal.timeout(40000),redirect:'error',...options});
 if(!r.ok){
 const message=await r.json().catch(()=>null);
 if(r.status===401&&message&&typeof message==='object'&&message.authRequired===true&&!path.startsWith('auth/')){
  enterAuthGate('Session expired — sign in again.');
 }
 const error=Error(typeof message==='string'?message:message?.authRequired?'Authentication required':'Station HTTP '+r.status);
 error.status=r.status;
 error.authRequired=Boolean(message&&typeof message==='object'&&message.authRequired===true);
 throw error;
 }
 return r;
}
async function wsRequest(path,method,body){
 const opts={method,headers:{'Content-Type':'application/json'}};
 if(body!==undefined)opts.body=JSON.stringify(body);
 return (await station(path,opts)).json();
}
async function loadWorkspace(silent=false){
 try{
 const next=await (await station('workspace')).json();
 workspaceState={...workspaceState,...next,settings:{...defaults,...(next.settings||{})}};
 storageError='';
 return true;
 }catch(e){
 storageError='Could not load workspace from server: '+e.message;
 if(!silent)toast(storageError);
 return false;
 }
}
const workspaceClient={
 snapshot:()=>workspaceState,
 refresh:loadWorkspace,
 async saveSettings(settings){
  const next=await wsRequest('workspace/settings','PUT',settings);
  workspaceState={...workspaceState,settings:{...defaults,...next}};
  return workspaceState.settings;
 },
 async saveChecks(nextChecks){
  const next=await wsRequest('workspace/checks','PUT',nextChecks);
  workspaceState={...workspaceState,checks:next};
  return next;
 },
 async createPreset(payload){
  const created=await wsRequest('workspace/presets','POST',payload);
  workspaceState={...workspaceState,presets:[created,...workspaceState.presets]};
  return created;
 },
 async deletePreset(id){
  await wsRequest('workspace/presets/'+encodeURIComponent(id),'DELETE');
  workspaceState={...workspaceState,presets:workspaceState.presets.filter(p=>p.id!==id)};
 },
 async createPrompt(payload){
  const created=await wsRequest('workspace/prompts','POST',payload);
  workspaceState={...workspaceState,prompts:[created,...workspaceState.prompts]};
  return created;
 },
 async deletePrompt(id){
  await wsRequest('workspace/prompts/'+encodeURIComponent(id),'DELETE');
  workspaceState={...workspaceState,prompts:workspaceState.prompts.filter(p=>p.id!==id)};
 },
 async savePins(pins){
  const res=await wsRequest('workspace/pins','PUT',{pins});
  workspaceState={...workspaceState,pins:res.pins};
  return res.pins;
 },
 async saveModelDefaults(id,values){
  const res=await wsRequest('workspace/model-defaults/'+encodeURIComponent(id),'PUT',values);
  workspaceState={...workspaceState,modelDefaults:{...workspaceState.modelDefaults,[id]:res.values}};
  return res.values;
 },
 async deleteModelDefaults(id){
  await wsRequest('workspace/model-defaults/'+encodeURIComponent(id),'DELETE');
  const next={...workspaceState.modelDefaults};
  delete next[id];
  workspaceState={...workspaceState,modelDefaults:next};
 },
 async createWorkflow(payload){
  const created=await wsRequest('workspace/workflows','POST',payload);
  workspaceState={...workspaceState,workflows:[created,...workspaceState.workflows]};
  return created;
 },
 async deleteWorkflow(id){
  await wsRequest('workspace/workflows/'+encodeURIComponent(id),'DELETE');
  workspaceState={...workspaceState,workflows:workspaceState.workflows.filter(w=>w.id!==id)};
 },
 async createPlan(payload){
  const created=await wsRequest('workspace/plans','POST',payload);
  workspaceState={...workspaceState,plans:[created,...workspaceState.plans]};
  return created;
 },
 async deletePlan(id){
  await wsRequest('workspace/plans/'+encodeURIComponent(id),'DELETE');
  workspaceState={...workspaceState,plans:workspaceState.plans.filter(p=>p.id!==id)};
 },
 async createComparison(payload){
  const created=await wsRequest('workspace/comparisons','POST',payload);
  workspaceState={...workspaceState,comparisons:[created,...workspaceState.comparisons]};
  return created;
 },
 async deleteComparison(id){
  await wsRequest('workspace/comparisons/'+encodeURIComponent(id),'DELETE');
  workspaceState={...workspaceState,comparisons:workspaceState.comparisons.filter(c=>c.id!==id)};
 },
 async importWorkspace(payload){
  const res=await wsRequest('workspace/import','POST',payload);
  workspaceState={...workspaceState,...res.workspace,settings:{...defaults,...(res.workspace.settings||{})}};
  return res;
 }
};
setWorkspaceClient(workspaceClient);
function scanLegacyBrowserStorage(){
 const data={};
 const counts={settings:0,checks:0,workflows:0,plans:0,presets:0,prompts:0,pins:0,modelDefaults:0};
 const foundKeys=[];
 try{
  const rawMain=localStorage.getItem('comfy-station-v1');
  if(rawMain){
   const parsed=JSON.parse(rawMain);
   if(parsed&&typeof parsed==='object'){
    foundKeys.push('comfy-station-v1');
    if(parsed.settings&&typeof parsed.settings==='object'){data.settings=parsed.settings;counts.settings=1;}
    if(parsed.checks&&typeof parsed.checks==='object'){data.checks=parsed.checks;counts.checks=Object.values(parsed.checks).filter(Boolean).length;}
    if(Array.isArray(parsed.workflows)&&parsed.workflows.length){data.workflows=parsed.workflows;counts.workflows=parsed.workflows.length;}
    if(Array.isArray(parsed.jobs)){
     const planned=parsed.jobs.filter(j=>j&&j.status==='Planned');
     if(planned.length){data.plans=planned;counts.plans=planned.length;}
    }
   }
  }
 }catch{}
 try{
  const rawPresets=localStorage.getItem('station-presets-v1');
  if(rawPresets){
   const arr=JSON.parse(rawPresets);
   if(Array.isArray(arr)&&arr.length){foundKeys.push('station-presets-v1');data.presets=arr;counts.presets=arr.length;}
  }
 }catch{}
 try{
  const rawPrompts=localStorage.getItem('station-prompt-pairs-v1');
  if(rawPrompts){
   const arr=JSON.parse(rawPrompts);
   if(Array.isArray(arr)&&arr.length){foundKeys.push('station-prompt-pairs-v1');data.prompts=arr;counts.prompts=arr.length;}
  }
 }catch{}
 try{
  const rawPins=localStorage.getItem('station-pinned-checkpoints-v1');
  if(rawPins){
   const arr=JSON.parse(rawPins);
   if(Array.isArray(arr)&&arr.length){foundKeys.push('station-pinned-checkpoints-v1');data.pins=arr;counts.pins=arr.length;}
  }
 }catch{}
 try{
  const modelDefaults={};
  for(let i=0;i<localStorage.length;i++){
   const k=localStorage.key(i);
   if(k&&k.startsWith(LEGACY_DEFAULT_PREFIX)){
    const id=k.slice(LEGACY_DEFAULT_PREFIX.length);
    if(/^[a-f0-9]{64}$/.test(id)){
     try{
      const v=JSON.parse(localStorage.getItem(k)||'null');
      if(v&&typeof v==='object'){modelDefaults[id]=v;foundKeys.push(k);counts.modelDefaults++;}
     }catch{}
    }
   }
  }
  if(counts.modelDefaults)data.modelDefaults=modelDefaults;
 }catch{}
 const total=Object.values(counts).reduce((a,b)=>a+b,0);
 return {foundKeys,counts,total,payload:{schema:'comfy-station-v2',data}};
}
function clearLegacyBrowserStorage(){
 for(const k of LEGACY_KEYS)localStorage.removeItem(k);
 const toRemove=[];
 for(let i=0;i<localStorage.length;i++){
  const k=localStorage.key(i);
  if(k&&k.startsWith(LEGACY_DEFAULT_PREFIX))toRemove.push(k);
 }
 for(const k of toRemove)localStorage.removeItem(k);
}
function formatImportSummary(res){
 const parts=[];
 for(const [k,v] of Object.entries(res.imported||{})){
  const s=res.skipped?.[k]||0;
  if(v||s)parts.push(`${k}: ${v} imported${s?`, ${s} skipped`:''}`);
 }
 return parts.length?parts.join(' · '):'No new records to import.';
}
function renderAuthGate(){
 const tsBlocked=authState.isRemote&&['both','tailscale-header'].includes(authState.authMode)&&!authState.tailscaleUserAllowed;
 const canPassword=authState.authMode!=='tailscale-header'&&!tsBlocked;
 const modeNote=authState.authMode==='both'?'Tailscale identity + operator passphrase required.':authState.authMode==='tailscale-header'?'Allowlisted Tailscale identity required.':'Enter your operator passphrase to unlock this workspace.';
 $('#app').innerHTML=`<main class="auth-screen"><section class="card auth-card" aria-labelledby="auth-title"><div class="auth-head"><img class="brand-mark" src="/station.svg" alt=""><div><h1 id="auth-title">Comfy Station</h1><p>${esc(modeNote)}</p></div></div>${authState.tailscaleUser?`<div class="pill ${authState.tailscaleUserAllowed?'green':'amber'}">Tailscale user: ${esc(authState.tailscaleUser)}</div>`:''}${authNotice?`<div class="hint amber" role="status">${esc(authNotice)}</div>`:''}${tsBlocked?`<div class="hint amber" role="alert">Your Tailscale identity is missing or not on this host's allowlist. Verify <code>tailscale serve</code> and <code>allowedTailscaleUsers</code> in <code>station.json</code>.</div>`:''}${canPassword?`<form id="auth-login-form" class="auth-form"><div class="field"><label for="auth-passphrase">Operator passphrase</label><input id="auth-passphrase" name="passphrase" type="password" autocomplete="current-password" required autofocus></div><div class="field"><label for="auth-label">Device label (optional)</label><input id="auth-label" name="label" maxlength="80" placeholder="e.g. Work laptop"></div><div id="auth-error" class="auth-error" role="alert" hidden></div><button type="submit" class="primary">Sign in</button></form>`:`<div id="auth-error" class="auth-error" role="alert" hidden></div><div class="button-row">${btn('Check access again','retry-auth','primary','refresh')}</div>`}</section></main>`;
 const retry=$('[data-action="retry-auth"]');
 if(retry)retry.onclick=()=>{authNotice='';bootstrap();};
 const form=$('#auth-login-form');
 if(form){
  form.onsubmit=async e=>{
   e.preventDefault();
   const errEl=$('#auth-error');
   const submitBtn=$('button[type="submit"]',form);
   errEl.hidden=true;
   errEl.textContent='';
   submitBtn.disabled=true;
   try{
    const passphrase=String($('#auth-passphrase').value||'');
    const label=String($('#auth-label').value||'').trim();
    const res=await fetch('/api/auth/login',{
     method:'POST',
     headers:{'Content-Type':'application/json'},
     redirect:'error',
     signal:AbortSignal.timeout(15000),
     body:JSON.stringify({passphrase,...(label?{label}:{})})
    });
    const body=await res.json().catch(()=>null);
    if(!res.ok){
     const retryAfter=res.headers.get('Retry-After');
     const msg=typeof body==='string'?body:(res.status===429?'Too many failed sign-in attempts. Try again later.':'Sign-in failed. Check your passphrase.');
     errEl.textContent=res.status===429&&retryAfter?`${msg} Wait ${retryAfter}s before retrying.`:msg;
     errEl.hidden=false;
     $('#auth-passphrase').value='';
     $('#auth-passphrase').focus();
     return;
    }
    authState={...authState,...body};
    authNotice='';
    authChecked=true;
    await finishAuthenticatedBoot();
   }catch(err){
    errEl.textContent='Could not reach Station: '+err.message;
    errEl.hidden=false;
   }finally{
    if(submitBtn.isConnected)submitBtn.disabled=false;
   }
  };
 }
}
function enterAuthGate(notice=''){
 const wasLocked=authChecked&&authState.authRequired&&!authState.authenticated;
 desktopJobs=[];
 unsentLocalJobs=[];
 workspaceState=emptyWorkspaceState();
 workspaceLoaded=false;
 storageError='';
 connected='';
 connectionText='Sign in required';
 activeSessions=[];
 sessionsError='';
 if($('#modal')?.open)$('#modal').close();
 if($('#scene-library-dialog')?.open)$('#scene-library-dialog').close();
 authState={...authState,authenticated:false,session:null};
 authChecked=true;
 if(!wasLocked||notice)authNotice=notice;
 renderAuthGate();
}
function switchUiMode(nextMode){
 const normalized=setUiMode(nextMode);
 if(normalized===uiMode)return;
 uiMode=normalized;
 const mapped=mapPageForMode(page,uiMode);
 page=mapped;
 location.hash=mapped;
 render();
 toast(uiMode==='power'?'Switched to Power Mode (full workbench).':'Switched to Creator Mode (simplified workspace).');
}
function sidebarNavHtml(){
 if(uiMode==='creator'){
  return `<div class="workspace">CREATOR WORKSPACE</div><nav aria-label="Main navigation">${nav('create','spark','Create')}${nav('characters','users','Characters')}${nav('gallery','image','Gallery')}${nav('activity','jobs','Queue')}<div class="nav-group">${nav('settings','settings','Settings')}</div></nav>`;
 }
 return `<div class="workspace">CREATE</div><nav aria-label="Main navigation">${nav('overview','grid','Overview')}${nav('studio','spark','New generation')}${nav('characters','users','Characters')}${nav('generate','code','API JSON')}<div class="nav-group"><div class="nav-section-label">REVIEW</div>${nav('jobs','jobs','Jobs')}${nav('gallery','image','Image gallery')}</div><div class="nav-group"><div class="nav-section-label">SYSTEM</div>${nav('models','folder','Model library')}${nav('workflows','workflow','Workflows')}${nav('connections','link','Connections')}${nav('setup','check','Setup checklist')}${nav('troubleshooting','help','Troubleshooting')}${nav('settings','settings','Settings')}</div></nav>`;
}
function render(){
 if(authLocked()){renderAuthGate();return;}
 const rawPrevMonitor=['overview','jobs','activity'].includes(page)?$('#live'):null;
 const previousMonitor=rawPrevMonitor&&rawPrevMonitor.dataset.compact===(page==='activity'?'1':'0')?rawPrevMonitor:null;
 if($('#generate-form'))generationDraft=Object.fromEntries(new FormData($('#generate-form')));
 const signOutBtn=authState.authRequired&&authState.authenticated?btn('Sign out','logout','small'):'';
 const powerDeepLinkBanner=uiMode==='creator'&&isPowerOnlyPage(page)?`<div class="hint intro-panel power-deeplink-bar"><span>Viewing Power Mode tool (<strong>${esc(pageNames[page])}</strong>).</span><span class="button-row no-margin"><button type="button" class="small" data-ui-mode="power">Switch to Power Mode</button><button type="button" class="small quiet" data-nav="create">Back to Create</button></span></div>`:'';
 const modeSwitchHtml=`<div class="mode-switch" role="group" aria-label="Interface mode"><button type="button" data-ui-mode="creator" aria-pressed="${uiMode==='creator'}">Creator</button><button type="button" data-ui-mode="power" aria-pressed="${uiMode==='power'}">Power</button></div>`;
 const supportLinkHtml=`<a class="support-link" href="https://ko-fi.com/voxinthemachine" target="_blank" rel="noopener noreferrer">${ico('heart')}<span>Support on Ko-fi</span></a>`;
 const connPillAction=uiMode==='power'?'connect':'test';
 const connPillTitle=uiMode==='power'?'Open Connections & access':'Test ComfyUI connection';
 $('#app').innerHTML=`<aside class="sidebar"><div class="brand"><img class="brand-mark" src="/station.svg" alt="">Comfy Station</div>${sidebarNavHtml()}<div class="sidebar-bottom">${modeSwitchHtml}${supportLinkHtml}<div class="local-note">${ico('shield')} Server workspace<br>Shared across clients</div></div></aside><button class="menu-shade" aria-label="Close navigation" data-action="menu"></button><div class="shell"><header class="topbar"><div class="breadcrumb"><button class="mobile-menu" data-action="menu" aria-expanded="false" aria-label="Toggle navigation">${ico('menu')}</button><span>${uiMode==='creator'?'Creator':'Power'}</span><span>/</span><strong>${pageNames[page]}</strong></div><div class="top-actions"><button type="button" class="pill connection-state ${connected?'green':''}" data-action="${connPillAction}" title="${connPillTitle}">${esc(connectionText)}</button>${signOutBtn}</div></header><main class="main">${storageError?`<div class="hint amber intro-panel">${esc(storageError)}</div>`:''}${powerDeepLinkBanner}${views[page]()}<footer><span>Comfy Station <span aria-hidden="true">·</span> Local-first generation workspace</span><span>GPU host + client <span aria-hidden="true">·</span> MIT License</span></footer></main></div>`;
 if(previousMonitor&&$('#live'))$('#live').replaceWith(previousMonitor);
 bind();
 if(page==='characters'&&uiMode==='creator'){
  mountCharacterRoster($('#characters'),{
   station,esc,toast,modal,
   onCreateScene:charKey=>{selectCreatorCharacter(charKey);selectCharacterForQuickScene(charKey);createMode='character';go('create');},
   onOpenGallery:({collection,q=''})=>{openLibraryCollection(collection,q);go('gallery');},
   onOpenPower:charKey=>{selectCharacterForQuickScene(charKey);uiMode=setUiMode('power');go('characters');toast('Switched to Power Mode for full revision editing.');}
  });
 }else if(page==='create'&&createMode==='character'){
  mountCreatorCharacterStudio($('#creator-studio'),{
   station,esc,toast,modal,
   openGallery:({collection,q=''})=>{openLibraryCollection(collection,q);go('gallery');},
   openWizard:({library,onCreated})=>openCharacterWizard({station,esc,modal,toast,library,onCreated})
  });
 }else if(page==='create'&&createMode==='freeform'){
  mountCreatorFreeform($('#creator-freeform'),{
   station,esc,toast,modal,workspace:workspaceClient,
   openGallery:({collection='',q=''})=>{openLibraryCollection(collection,q);go('gallery');}
  });
 }else if(page==='characters'){
  Promise.resolve(mountCharacters($('#characters'),{
   station,esc,toast,modal,
   openGallery:({collection,q=''})=>{openLibraryCollection(collection,q);go('gallery');}
  })).catch(e=>{if($('#characters'))$('#characters').innerHTML=`<section class="card card-body"><p class="hint amber">Could not load Characters: ${esc(e?.message||'Unknown error')}</p></section>`;});
 }
 if($('#generate-form'))for(const [key,value] of Object.entries(generationDraft)){const field=$('#generate-form').elements.namedItem(key);if(field)field.value=value;}
}
function go(p){
 if(authLocked())return;
 if($('#modal')?.open)$('#modal').close();
 if($('#scene-library-dialog')?.open)$('#scene-library-dialog').close();
 page=p;location.hash=p;render();
 window.scrollTo({top:0,behavior:'instant'});
 const title=$('main h1');
 if(title){title.tabIndex=-1;title.focus({preventScroll:true});}
}
window.addEventListener('hashchange',()=>{if(authLocked())return;const p=location.hash.slice(1);if(Object.hasOwn(pageNames,p)&&p!==page){if($('#modal')?.open)$('#modal').close();if($('#scene-library-dialog')?.open)$('#scene-library-dialog').close();page=p;render();}});
const checkedCount=()=>checks.filter(([id])=>workspaceState.checks[id]).length;
const checklist=(all=false)=>`<div class="steps">${(all?checks:checks.slice(0,4)).map(([id,title,desc])=>`<label class="check-row ${workspaceState.checks[id]?'done':''}"><input type="checkbox" data-check="${id}" ${workspaceState.checks[id]?'checked':''}><span>${title}${all?`<small>${desc}</small>`:''}</span></label>`).join('')}</div>`;
function overview(){
 return `${header('Overview',esc(workspaceState.settings.desktop)+' · '+esc(workspaceState.settings.gpu),btn('New generation','new','primary','plus'))}
 ${monitorView()}
 <section class="card section-space"><div class="card-head"><h2>Latest images <small id="library-count"></small></h2><button class="small quiet" data-nav="gallery">Open gallery →</button></div>
 <div id="recent-images" class="recent-strip">Loading host images…</div></section>
 <section class="card section-space"><div class="card-head"><h2>Recent jobs</h2>${btn('View all','jobs','small quiet')}</div><div id="job-list"></div></section>`;
}
async function updateRecent(){
 const strip=$('#recent-images');
 if(!strip)return;
 try{
 const {all,rows}=await (await station('library')).json();
 if(!strip.isConnected)return;
 $('#library-count').textContent='· '+all+' total';
 const recent=rows.slice(0,6);
 const key=recent.map(r=>r.id).join(':');
 if(strip.dataset.key===key)return;
 strip.dataset.key=key;
 strip.innerHTML=recent.length?recent.map(row=>`<button title="${esc(row.name)}" data-recent="${row.id}"><img src="/api/library/${row.id}/thumb" alt="${esc(row.name)}"></button>`).join(''):'No host images yet.';
 strip.onclick=e=>{
 const id=e.target.closest('[data-recent]')?.dataset.recent;
 if(id){openLatest(id);go('gallery');}
 };
 }catch{strip.textContent='Gallery unavailable. Retrying…';delete strip.dataset.key;}
}
function renderSessionsList(){
 const host=$('#sessions-list');
 if(!host)return;
 if(sessionsLoading){host.innerHTML='<p class="muted-small">Loading active sessions…</p>';return;}
 if(sessionsError){host.innerHTML=`<p class="error-note">${esc(sessionsError)}</p>`;return;}
 if(!activeSessions.length){host.innerHTML='<p class="muted-small">No active passphrase sessions.</p>';return;}
 host.innerHTML=activeSessions.map(s=>`<div class="session-row"><div class="list-row-main"><h3>${esc(s.label)} ${s.current?'<span class="pill green">This device</span>':''}</h3><p>${s.tailscaleUser?`Tailscale: ${esc(s.tailscaleUser)} · `:''}Last seen ${esc(new Date(s.lastSeenAt).toLocaleString())} · Expires ${esc(new Date(s.expiresAt).toLocaleString())}</p></div><button type="button" class="small" data-revoke-session="${esc(s.id)}">Revoke</button></div>`).join('');
 $$('[data-revoke-session]',host).forEach(b=>b.onclick=async()=>{
  const id=b.dataset.revokeSession;
  const target=activeSessions.find(s=>s.id===id);
  try{
   await station('auth/sessions/'+encodeURIComponent(id),{method:'DELETE'});
   if(target?.current){enterAuthGate('Signed out this device.');return;}
   toast('Session revoked.');
   loadSessions();
  }catch(e){
   if(!e.authRequired)toast('Could not revoke session: '+e.message);
  }
 });
}
async function loadSessions(){
 if(authLocked()||!authState.remoteAccessEnabled||sessionsLoading)return;
 sessionsLoading=true;
 sessionsError='';
 renderSessionsList();
 try{
  const data=await (await station('auth/sessions')).json();
  activeSessions=Array.isArray(data.sessions)?data.sessions:[];
 }catch(e){
  if(e.authRequired)return;
  sessionsError='Could not load sessions: '+e.message;
 }finally{
  sessionsLoading=false;
  renderSessionsList();
 }
}
function securitySessionsCard(){
 if(!authState.authRequired||!authState.authenticated)return '';
 return `<section class="card section-space" id="security-sessions"><div class="card-head"><h2>Security & active sessions</h2><span class="pill green">${esc(authState.authMode)}</span></div><div class="card-body"><p>${authState.tailscaleUser?`Signed in as <strong>${esc(authState.tailscaleUser)}</strong>. `:''}Active passphrase sessions are stored as SHA-256 hashes only in SQLite so backups never expose live session tokens.</p><div id="sessions-list" class="section-space"></div><div class="button-row">${btn('Refresh sessions','refresh-sessions','small','refresh')}${btn('Sign out','logout','small')}${btn('Sign out all devices','logout-all','small danger','trash')}</div></div></section>`;
}
function settings(){
 const s=workspaceState.settings;
 const legacy=scanLegacyBrowserStorage();
 const f=(key,label,placeholder='',full=false)=>`<div class="field ${full?'full':''}"><label for="${key}">${label}</label><input id="${key}" name="${key}" value="${esc(s[key])}" placeholder="${esc(placeholder)}"></div>`;
 const legacySummary=Object.entries(legacy.counts).filter(([,n])=>n>0).map(([k,n])=>`${n} ${k}`).join(' · ');
 const legacyPanel=legacy.foundKeys.length?`<section class="card section-space" id="legacy-migration"><div class="card-head"><h2>Legacy browser data found</h2><span class="pill amber">Opt-in import</span></div><div class="card-body"><p>This browser profile contains older local data that is no longer read automatically: <strong>${esc(legacySummary||'Saved keys detected')}</strong>.</p><p class="muted-small">Importing merges into server SQLite without overwriting existing records. Theme and notification settings stay on this device.</p><div class="button-row">${btn('Import legacy browser data to server','import-legacy','primary','upload')}${btn('Clear legacy browser copies','clear-legacy','','trash')}</div><p id="legacy-status" role="status"></p></div></section>`:'';
 const hostFormHtml=`<form id="settings-form"><div class="grid-equal"><section class="card"><div class="card-head"><h2>Hardware profile</h2>${ico('desktop')}</div><div class="card-body fields">${f('desktop','GPU host name')}${f('laptop','Client name')}${f('os','Host operating system')}${f('cpu','Host CPU')}${f('gpu','Graphics card')}${f('vram','VRAM')}</div></section><section class="card"><div class="card-head"><h2>Connection profile</h2>${ico('link')}</div><div class="card-body fields">${f('endpoint','Legacy endpoint (notes only)','https://your-private-host.example',true)}${f('host','Host / IP','gpu-host.local')}${f('user','SSH username','Your SSH username')}${f('port','ComfyUI port','8188')}<div class="field"><label>Credentials</label><div class="muted-small">Use your client SSH tunnel or Tailscale remote access. Do not store passwords or tokens here.</div></div></div></section></div><section class="card section-space"><div class="card-head"><h2>Paths & workspace notes</h2><span class="pill">Editable references</span></div><div class="card-body fields">${f('root','ComfyUI root directory','/absolute/path/to/ComfyUI',true)}${f('models','Model directory')}${f('output','Output directory')}<div class="field full"><label for="notes">Hardware / workflow notes</label><textarea id="notes" name="notes">${esc(s.notes)}</textarea><small>Paths are reference notes. Changing them does not move host files or change ComfyUI’s launch arguments.</small></div></div></section><div class="button-row"><button type="submit" class="primary">${ico('check')}Save settings</button><span class="save-note">Saved in server SQLite. These notes do not change host services.</span></div></form>${legacyPanel}<section class="card section-space"><div class="card-head"><h2>Backup & portability</h2></div><div class="card-body"><p>Export server workspace settings, checklist, presets, prompt pairs, model pins, defaults, workflows, plans, and saved A/B comparison sets as <code>comfy-station-v2</code> JSON. Images are kept separately in Image gallery. Import accepts both <code>v2</code> and legacy <code>v1</code> backups and merges without overwriting existing records.</p><div class="button-row">${btn('Export workspace','export','','download')}${btn('Import workspace','import-backup','','upload')}</div></div></section>`;
 const hostBody=uiMode==='creator'?`<details class="section-space"><summary>Host &amp; advanced workspace settings</summary><div class="detail-content">${hostFormHtml}</div></details>`:hostFormHtml;
 return `${header(uiMode==='creator'?'Settings':'Workspace settings',uiMode==='creator'?'Customize appearance, interface mode, and notifications.':'Keep hardware, network details, and filesystem paths in one place.')}${preferences()}${securitySessionsCard()}${hostBody}`;
}
function connections(){return `${header('Connections & access','GPU host service · SSH loopback tunnel or optional Tailscale HTTPS')}<section class="card option-card"><h3>Connect via SSH loopback tunnel (default)</h3><p>Open Comfy Station from the launcher. Unlock the SSH key if prompted. The launcher starts ComfyUI on demand on your configured GPU host and brings up the loopback tunnel.</p><pre>systemctl --user status comfy-station-tunnel</pre><p>Open http://127.0.0.1:3000 on the client. ComfyUI stays on GPU host loopback. Configure your SSH alias and port in <code>~/.config/comfy-station/client.env</code>. Profile notes never change the service.</p><h3>Optional authenticated remote access (Tailscale)</h3><p>To connect from a laptop without SSH, configure opt-in <code>remoteAccess</code> in <code>station.json</code> and proxy HTTPS to <code>http://127.0.0.1:3000</code> using <code>tailscale serve</code>. See <code>deploy/TAILSCALE_SETUP.md</code> for setup, <code>auth-cli.ts</code> passphrase provisioning, and rollback.</p>${btn('Test connection','test','primary','refresh')}<p id="connection-detail" role="status">${esc(connectionText)}</p></section>`;}
function setup(){return `${header('Setup checklist','A repeatable route from an existing installation to reliable remote generation.',btn('Connection options','connections','','link'))}<div class="grid2"><section class="card"><div class="card-head"><h2>Workspace readiness</h2><span class="pill purple">${checkedCount()} / ${checks.length} complete</span></div><div class="card-body"><div class="progress-track"><span style="width:${checkedCount()/checks.length*100}%"></span></div>${checklist(true)}</div></section><section class="card"><div class="card-head"><h2>Start with what’s already running</h2></div><div class="card-body"><p>Station and ComfyUI run as separate user services on the GPU host. The client launcher starts ComfyUI on demand. To inspect the GPU host without changing anything:</p><pre>systemctl --user status comfy-station comfyui --no-pager
journalctl --user -u comfyui -n 40 --no-pager</pre><p>On the client, check the private SSH tunnel:</p><pre>systemctl --user status comfy-station-tunnel</pre><div class="hint">Run these checks only if you need to troubleshoot. Setup notes and checkboxes never change a service.</div></div></section></div><section class="card instructions"><div class="guide-section"><h3>Verify the GPU before touching the workflow</h3><p>Run <code>nvidia-smi</code> on the GPU host. Then check PyTorch inside the exact virtual environment used by your service:</p><pre>python -c "import torch; print(torch.__version__); print(torch.cuda.is_available()); print(torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CUDA unavailable')"</pre><p>If CUDA is unavailable, align the driver and the official PyTorch installation instructions with that environment. Avoid changing a working driver just to match an arbitrary version in a guide.</p></div><div class="guide-section"><h3>Keep a known-good local baseline</h3><p>Use a model already installed and trusted. Start with batch size 1 and a model-appropriate modest resolution. Save seed, dimensions, sampler, scheduler, steps, and runtime. Available VRAM depends on host workloads and your graph.</p></div><div class="guide-section"><h3>Choose access, then export the workflow</h3><p>Begin with an SSH tunnel. Forward the dashboard port, not ComfyUI. In ComfyUI, save an API-format export. Standard editor JSON and API JSON are different formats; this app checks for API nodes before submission.</p></div><div class="guide-section"><h3>Finish with one complete round trip</h3><p>Submit a small job, keep the returned prompt ID, refresh its status, and download the original output. Confirm the host original still exists. Test again after a service restart. Back up workflows, custom-node revisions, and model notes separately from generated images.</p></div></section>${sources()}`;}
function studio(){return `${header('New generation','Set your prompt and review the settings before generating.')}<div id="studio"><p id="offline-note" class="hint amber" role="status" hidden></p><form></form><div id="submission-message" class="status-line" role="status">Loading installed options…</div></div>`;}
function generate(){return `${header('API JSON','Save a plan now, or submit an API workflow to your connected GPU host.')}<form id="generate-form"><div class="grid2"><section class="card"><div class="card-head"><h2>Generation brief</h2><span class="pill purple">YOUR WORKFLOW, UNCHANGED</span></div><div class="card-body fields"><div class="field full"><label for="job-name">Job name</label><input id="job-name" name="name" required maxlength="120" placeholder="e.g. Character lighting exploration"></div><div class="field full"><label for="workflow-select">Saved API workflow</label><select id="workflow-select"><option value="">Paste or import a workflow below</option>${workspaceState.workflows.map(w=>`<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select></div><div class="field full"><label for="job-notes">Prompt / planning notes</label><textarea id="job-notes" name="notes" placeholder="Describe the idea, model, or changes you want to make."></textarea><small>Notes are for tracking. To change the generated image, edit the node inputs in the API JSON below.</small></div><div class="field full"><div class="flex between"><label for="api-json">ComfyUI API workflow JSON</label>${btn('Import JSON','import-json','small','upload')}</div><textarea id="api-json" class="code" name="json" rows="13" spellcheck="false" placeholder='{"3": {"class_type": "KSampler", "inputs": {...}}, ...}'></textarea><small>The complete API graph is sent as supplied. This app does not guess which nodes contain your prompt or settings.</small></div><div class="field full"><label for="workflow-notes">Workflow / dependency notes</label><input id="workflow-notes" name="dependencies" placeholder="Checkpoint filename, LoRA, required custom nodes / versions"></div><div class="field full"><div class="button-row no-margin"><button type="button" id="check-api">Check dependencies</button><button type="submit" name="intent" value="plan">${ico('check')}Save plan</button><button type="submit" name="intent" value="live" class="primary" ${busy?'disabled':''}>${ico('spark')}Submit to GPU host</button></div><div id="submission-message" class="status-line" role="status"></div></div></div></section><div><section class="card"><div class="card-head"><h2>Before you submit</h2>${ico('shield')}</div><div class="card-body"><div class="endpoint">${esc('GPU host · /api/health')}</div><p id="offline-note" class="hint amber" role="status" hidden></p>${btn('Test connection','test','small','refresh')}<div class="divider"></div><h3>A plan is just a plan</h3><p>“Save plan” creates a server-stored tracking record. Only “Submit to GPU host” sends an execution request to ComfyUI.</p><h3>Start small on limited VRAM</h3><p>Use batch size 1, keep other GPU applications closed, and establish a baseline before adding upscaling or ControlNet.</p><h3>Use a SaveImage node</h3><p>Station automatically indexes host originals in Image gallery. Temporary previews are not collected.</p></div></section><div class="hint section-space">Live jobs, plans, and saved workflows live in server SQLite on the GPU host and are covered by <code>node src/backup.ts</code>.</div></div></div></form>`;}
function statusPill(s){return `<span class="pill ${s==='Completed'?'green':['Running','Queued'].includes(s)?'purple':['Failed','Submission unknown','Unknown'].includes(s)?'amber':''}">${esc(s)}</span>`;}
let jobSearch='';
function resetJobs(){jobFilter='All';jobSearch='';}
function jobSummary(job){
 const v=studioValues(job.graph);
 return v?`${v.width} × ${v.height} · ${v.steps} steps · Seed ${v.seed} · ${v.ckpt_name}`:'';
}
function jobDuration(ms){if(!Number.isFinite(ms)||ms<0)return'';const s=Math.max(0,Math.round(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
function jobRow(j,ready){
 const summary=jobSummary(j);
 const output=j.outputs?.length;
 const dur=jobDuration(j.durationMs);
 const group=output&&comparisonFolder(j.graph);
 return `<div class="list-row job-row"><div class="iconbox">${ico(j.status==='Planned'?'jobs':'spark')}</div>
 <div class="list-row-main"><h3>${esc(j.name)}</h3>
 <p>${esc(new Date(j.created).toLocaleString())}${dur?' · Ran '+dur:''}${output?' · '+output+(output===1?' image':' images'):''}</p>
 ${summary?`<small>${esc(summary)}</small>`:''}
 ${j.error?`<p class="error-note">${esc(j.error)}</p>`:''}</div>
 ${statusPill(j.status)}
 ${group&&ready.has(group)?`<button class="small quiet" data-pair="${group}">Compare A/B</button>`:''}
 <button class="small" data-job="${esc(j.id)}" aria-label="Details for ${esc(j.name)}">${output?'View':'Details'}</button></div>`;
}
function comparisonSetsCard(){
 const sets=workspaceState.comparisons||[];
 if(!sets.length)return '';
 const axisLabels={ckpt_name:'Model',seed:'Seed',positive:'Positive prompt'};
 return `<section class="card section-space" id="saved-comparisons"><div class="card-head"><h2>Saved comparison sets <small>· ${sets.length}</small></h2></div>${sets.map(c=>`<div class="list-row"><div class="iconbox">${ico('workflow')}</div><div class="list-row-main"><h3>${esc(c.name)}</h3><p>${esc(c.family==='separate'?'Anima':'SDXL')} · Axis: ${esc(axisLabels[c.axis]||c.axis)} · ${esc(new Date(c.createdAt).toLocaleString())}</p></div><button type="button" class="small" data-open-comparison="${esc(c.id)}">Open pair</button><button type="button" class="small quiet" data-delete-comparison="${esc(c.id)}" aria-label="Delete comparison set ${esc(c.name)}">${ico('trash')}</button></div>`).join('')}</section>`;
}
function updateJobs(){
 const jobsList=allJobs();
 const badge=$('#active-count');
 const n=filterJobs(jobsList,'Active','').length;
 if(badge){badge.textContent=n?n+' active':'';badge.hidden=!n;}
 const area=$('#job-list');
 if(!area)return;
 const list=page==='overview'?jobsList.slice(0,4):filterJobs(jobsList,jobFilter,jobSearch);
 const count=$('#job-count');
 if(count)count.textContent=list.length+' of '+jobsList.length;
 const ready=new Set(),seen=new Set();
 for(const job of jobsList){
   if(!job.outputs?.length||!job.desktopJob)continue;
   const folder=comparisonFolder(job.graph);
   if(!folder)continue;
   if(seen.has(folder))ready.add(folder);
   seen.add(folder);
 }
 const markup=list.length?list.map(j=>jobRow(j,ready)).join(''):jobsList.length?
 '<div class="gallery-empty"><div>No matching jobs. <button class="quiet small" id="clear-jobs">Clear filters</button></div></div>':
 '<div class="gallery-empty">No jobs yet. Save a plan or create a generation.</div>';
 if(area.lastMarkup===markup)return;
 area.lastMarkup=markup;
 const focused=document.activeElement?.dataset?.job;
 area.innerHTML=markup;
 if(focused)$$('[data-job]',area).find(b=>b.dataset.job===focused)?.focus({preventScroll:true});
 area.onclick=e=>{
 const b=e.target.closest('[data-job]');
 if(b)jobDetails(b.dataset.job);
 if(e.target.dataset.pair){openLibrary('',e.target.dataset.pair);go('gallery');}
 if(e.target.id==='clear-jobs'){resetJobs();render();$('#job-search').focus();}
 };
}
function jobs(){
 return `${header('Jobs','Monitor the GPU host and review past generations.',btn('New generation','new','primary','plus'))}${monitorView()}
 ${comparisonSetsCard()}
 <section class="card job-history"><div class="card-head"><h2>History <small id="job-count"></small></h2>${btn('Refresh','refresh-jobs','small quiet','refresh')}</div>
 <div class="history-tools"><input id="job-search" aria-label="Search jobs" type="search" placeholder="Search name, notes, file or prompt ID" value="${esc(jobSearch)}">
 <select id="job-filter" aria-label="Filter by job status">${['All','Active','Planned','Completed','Failed','Cancelled','Unknown'].map(t=>`<option value="${t}" ${jobFilter===t?'selected':''}>${t==='All'?'All statuses':t}</option>`).join('')}</select></div>
 <div id="job-list"></div></section>`;
}
function gallery(){return libraryView({header,btn,ico});}
function workflows(){return `${header('Workflows & models','A small, reproducible library stored on the GPU host.',btn('Import API workflow','save-workflow','primary','upload'))}<section class="card"><div class="card-head"><h2>Your API workflows</h2><span class="muted-small">${workspaceState.workflows.length} saved</span></div>${workspaceState.workflows.length?workspaceState.workflows.map(w=>`<div class="list-row"><span class="iconbox">${ico('workflow')}</span><div class="list-row-main"><h3>${esc(w.name)}</h3><p>${Object.keys(w.graph).length} nodes · ${esc(w.notes||'Add dependency notes when creating a job.')}</p></div><button class="small" data-use-workflow="${esc(w.id)}">Use workflow</button><button class="small quiet" data-remove-workflow="${esc(w.id)}" aria-label="Remove workflow">${ico('trash')}</button></div>`).join(''):empty('workflow','Bring your known-good workflow','Export API-format JSON from ComfyUI. Keep the editable graph and its dependency notes in this library.',btn('Import API workflow','save-workflow','small','upload'))}</section><div class="grid-equal section-space"><section class="card option-card"><span class="pill purple">STARTING POINT</span><h3>Baseline text to image</h3><p>Start with a checkpoint you already use successfully. Keep one fixed seed and batch size 1. Record prompt, negative prompt, dimensions, sampler, scheduler, steps, CFG, and end-to-end time.</p><p>Use your own measured result to compare workflow changes. Caching and changed nodes can affect runtime comparisons.</p></section><section class="card option-card"><span class="pill">CHARACTER CONSISTENCY</span><h3>Reference-conditioned workflow</h3><p>Keep character references separate from outfit and setting instructions. Record the exact reference image, matching adapter / vision encoder, checkpoint family, and conditioning weight.</p><p>Only add trusted custom nodes after a baseline works. Pin their revisions. Treat LoRAs, VAEs, and adapters as model-family-specific dependencies.</p></section></div><section class="card section-space"><div class="card-head"><h2>Model & path notes</h2>${btn('Edit notes','settings','small quiet')}</div><div class="card-body"><div class="fields"><div><div class="mini-label">MODEL DIRECTORY</div><div class="endpoint">${esc(workspaceState.settings.models)}</div></div><div><div class="mini-label">COMFYUI DIRECTORY</div><div class="endpoint">${esc(workspaceState.settings.root)}</div></div></div><p class="workflow-notes">${esc(workspaceState.settings.notes)}</p><p>Typical folders include <code>checkpoints</code>, <code>vae</code>, <code>loras</code>, and <code>controlnet</code>. Use <code>extra_model_paths.yaml</code> when models live outside the install; confirm the paths in your own service.</p></div></section>`;}
const problems=[['GPU host is unreachable','Check that the GPU host is powered on and awake, both machines are on the intended network, and the service is running. A guest or isolated IoT Wi-Fi network may block peer access. Confirm the actual host address before changing firewall rules.','systemctl status comfyui --no-pager\nss -ltnp | rg 8188'],['SSH works but the browser says connection failed','Forward port 3000 to the GPU host Station service. Open http://127.0.0.1:3000 and test the connection. Port 8188 alone only opens the native editor.',''],['CUDA unavailable or wrong Python environment','Compare the service’s ExecStart Python with the virtual environment you tested. Confirm nvidia-smi works first. Use the official PyTorch instructions for your driver / platform, and restart the service only after saving the working configuration.','nvidia-smi\nsystemctl cat comfyui'],['CUDA out of memory','Reduce batch size to 1, reduce dimensions or upscale in a separate stage, close other GPU applications, and remove extra conditioning while diagnosing. Benchmark your actual workflow. Consider ComfyUI’s documented memory flags only after establishing a baseline; do not force unsupported precision modes.',''],['Workflow JSON rejected or custom nodes missing','Export API format rather than the normal editor workflow. Check every referenced checkpoint filename and node class exists on the GPU host. Read the node_errors returned from /prompt; install only trusted dependencies and keep a record of versions.',''],['Job shows Unknown or Submission unknown','Unknown means the prompt ID is missing from queue and history, for example after a restart or history cleanup. Submission unknown means the POST did not return a usable receipt; the server may still have accepted it. Inspect ComfyUI queue/history before retrying. Never automatically replay a request.',''],['Completed job has no gallery image','Use a SaveImage output node rather than only PreviewImage. Open Image gallery and refresh the index. Only supported permanent originals are indexed. Check disk permissions, the configured output root, and free disk space. Non-image outputs are not imported by this app.',''],['Client went to sleep or Wi-Fi dropped','The GPU host can continue working while this page is closed. Reconnect and refresh to reconcile queue and history. Browser polling pauses when the tab or client sleeps; the GPU host continues checking jobs.',''],['Workspace changes fail to save','Workspace presets, prompt pairs, model pins, workflows, plans, and comparison sets are stored on the GPU host (no silent localStorage fallback). Confirm the Station tunnel is connected and retry.','']];
function troubleshootingResultsHtml(query){
 const list=problems.filter(p=>p.join(' ').toLowerCase().includes(query.toLowerCase()));
 return list.map(([q,a,c])=>`<details><summary>${q}</summary><div class="detail-content"><p>${a}</p>${c?`<pre>${esc(c)}</pre>`:''}</div></details>`).join('')||empty('help','No matching topic','Try a broader term.');
}
function troubleshooting(){return `${header('Troubleshooting','Find the failing layer, then make one change at a time.')}<div class="help-search"><label for="help-search">Search guidance</label><input id="help-search" type="search" placeholder="Try CUDA, CORS, SSH, or missing images…" value="${esc(helpSearch)}" style="margin-top:8px"></div><div id="help-results">${troubleshootingResultsHtml(helpSearch)}</div>${sources()}`;}
function sources(){return `<div class="section-space"><div class="mini-label">OFFICIAL COMFYUI REFERENCES</div><div class="source-links"><a href="https://github.com/Comfy-Org/ComfyUI" target="_blank" rel="noopener">Install & model paths</a><a href="https://github.com/Comfy-Org/ComfyUI/blob/master/comfy/cli_args.py" target="_blank" rel="noopener">Launch flags</a><a href="https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx" target="_blank" rel="noopener">Server API routes</a><a href="https://github.com/Comfy-Org/ComfyUI/blob/master/script_examples/websockets_api_example.py" target="_blank" rel="noopener">API workflow example</a></div></div>`;}
function create(){
 const switcher=`<div class="tab-row create-mode-tabs" role="tablist" aria-label="Creation type"><button type="button" role="tab" data-create-mode="character" aria-selected="${createMode==='character'}" class="${createMode==='character'?'active':''}">Character Scene</button><button type="button" role="tab" data-create-mode="freeform" aria-selected="${createMode==='freeform'}" class="${createMode==='freeform'?'active':''}">Freeform Image</button></div>`;
 const body=createMode==='character'
  ?'<div id="creator-studio"></div>'
  :'<div id="creator-freeform"></div>';
 return `${header('Create','Put a character into a new outfit, pose, and setting — or generate a freeform image.')}${switcher}${body}`;
}
function activity(){
 return `${header('Queue','Watch active generations and review recent results.',btn('Create new','new','primary','plus'))}${monitorView({compact:true})}
 <section class="card job-history"><div class="card-head"><h2>Recent generations <small id="job-count"></small></h2>${btn('Refresh','refresh-jobs','small quiet','refresh')}</div>
 <div class="history-tools"><input id="job-search" aria-label="Search generations" type="search" placeholder="Search name, notes, or filename" value="${esc(jobSearch)}">
 <select id="job-filter" aria-label="Filter by status">${['All','Active','Completed','Failed','Cancelled','Unknown'].map(t=>`<option value="${t}" ${jobFilter===t?'selected':''}>${t==='All'?'All statuses':t}</option>`).join('')}</select></div>
 <div id="job-list"></div></section>`;
}
const views={create,activity,characters:()=>header('Characters',uiMode==='creator'?'Browse your characters or create a new one with the guided builder.':'Generate a character in new outfits, poses, and settings — or run fixed-seed experiments.')+'<div id="characters"></div>',models:()=>modelView(header),overview,studio,generate,jobs,gallery,setup,connections,workflows,troubleshooting,settings};
function modal(content,{title='Comfy Station',dismissOnBackdrop=true}={}){const dlg=$('#modal');dlg.setAttribute('aria-labelledby','modal-title');dlg.dataset.dismissBackdrop=dismissOnBackdrop?'1':'0';if(!dlg.dataset.backdropBound){dlg.dataset.backdropBound='1';dlg.addEventListener('click',e=>{if(e.target===dlg&&dlg.dataset.dismissBackdrop!=='0')dlg.close();});}$('#modal-content').innerHTML=`<div class="flex between modal-header"><h2 id="modal-title">${esc(title)}</h2><button class="quiet small" id="close-modal" aria-label="Close dialog">${ico('close')}</button></div>${content}`;$('#close-modal').onclick=()=>dlg.close();if(!dlg.open)dlg.showModal();}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=safeFilename(name);a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
function downloadJSON(v,name){downloadBlob(new Blob([JSON.stringify(v,null,2)],{type:'application/json'}),name);}
function pick(accept,multiple=false){return new Promise(resolve=>{const input=document.createElement('input');input.type='file';input.accept=accept;input.multiple=multiple;input.onchange=()=>resolve([...input.files]);input.oncancel=()=>resolve([]);input.click();});}
async function readJSON(file){if(file.size>5*1024*1024)throw new Error('JSON file is too large. Maximum size is 5 MB.');try{return JSON.parse(await file.text());}catch{throw new Error('This file is not valid JSON.');}}
async function getGraph(){const files=await pick('.json,application/json');if(!files.length)return null;return {graph:validateWorkflow(await readJSON(files[0])),name:files[0].name.replace(/\.json$/i,'')};}
let checking=false;
async function testConnection(silent=false){
 if(checking)return;
 checking=true;
 try{
 const {version}=await (await station('health',{signal:AbortSignal.timeout(10000)})).json();
 connected='Host';connectionText='ComfyUI '+version+' online';
 }catch(e){
 connected='';connectionText=e.status===502?'ComfyUI offline · open the Station launcher':'Station unavailable · check SSH';
 }finally{checking=false;}
 for(const badge of $$('.connection-state')){
 badge.textContent=connectionText;badge.classList.toggle('green',!!connected);
 }
 if($('#connection-detail'))$('#connection-detail').textContent=connectionText;
 if(connected&&$('#studio')&&!$('#studio form').children.length&&!$('#studio').dataset.loading&&!$('#studio').dataset.noRecipe)loadStudio();
 syncAvailability();
 if(!silent)toast(connectionText);
}
function syncAvailability(){
 for(const button of $$('button[type=submit][value=live]'))button.disabled=busy||!connected;
 const note=$('#offline-note');
 if(note){note.hidden=!!connected||connectionText==='Checking connection…';note.textContent=note.hidden?'':connectionText+'. Plans and workspace edits require a live Station connection.';}
}
async function loadStudio(){
 const host=$('#studio');
 host.dataset.loading='yes';
 await mountStudio(host,{
  station,
  esc,
  submit,
  toast,
  modal,
  workspace:workspaceClient,
  onComparisonSaved:()=>{resetJobs();go(uiMode==='creator'?'activity':'jobs');},
  remount:()=>go(page==='create'?'create':'studio'),
  submitPair:recordRuns,
  browseModel:model=>{openLibrary(model);go('gallery');},
  retryConnection:()=>{
    if(!host.isConnected||host.dataset.loading)return;
    loadStudio();
    testConnection(true);
  }
 });
 delete host.dataset.loading;
 syncAvailability();
}
async function submit(form,intent,prepared=null){
 if(busy){toast('A submission is in progress.');return;}
 const values=new FormData(form),name=String(values.get('name')||'').trim(),notes=String(values.get('notes')||'').trim(),raw=String(values.get('json')||'').trim();
 if(!name)return;
 let graph=prepared;
 try{
  checkPortable(Object.fromEntries(values));
  if(raw)graph=validateWorkflow(JSON.parse(raw));
  if(graph)checkPortable(graph);
  if(intent==='live'&&!graph)throw new Error('Import or paste an API workflow before submitting.');
  if(intent==='live'&&!connected)throw new Error('GPU host offline. Launch Comfy Station and wait for the connection.');
 }catch(e){$('#submission-message').textContent=e.message;return;}
 return recordRuns(form,[{name,notes,graph,...(raw?{graphRaw:raw}:{}),dependencies:String(values.get('dependencies')||'')}],intent);
}
async function recordRuns(form,runs,intent){
 if(busy)return toast('A submission is already in progress.');
 const live=intent==='live';
 if(live&&!connected)return toast('GPU host offline. No requests were sent.');
 const modelVersionsFor=run=>form.modelVersions&&Object.fromEntries(Object.entries(form.modelVersions).filter(([key])=>run.graph&&Object.values(run.graph).some(n=>Object.values(n.inputs).includes(key.slice(key.indexOf('/')+1)))));
 resetJobs();
 if(!live){
  try{
   for(const run of runs){
    await workspaceClient.createPlan({
     id:crypto.randomUUID(),
     name:run.name,
     notes:run.notes||'',
     dependencies:run.dependencies||'',
     ...(run.graphRaw?{graphRaw:run.graphRaw}:run.graph?{graph:run.graph}:{}),
     modelVersions:modelVersionsFor(run),
     created:new Date().toISOString()
    });
   }
   toast((runs.length===2?'Both plans saved.':'Plan saved.')+' Nothing was sent to the GPU host.');
   go(uiMode==='creator'?'activity':'jobs');
  }catch(e){
   toast('Could not save plan on server: '+e.message);
   if($('#submission-message'))$('#submission-message').textContent=e.message;
  }
  return;
 }
 const jobs=runs.map(run=>({notes:'',dependencies:'',...run,modelVersions:modelVersionsFor(run),id:crypto.randomUUID(),created:new Date().toISOString(),status:'Submitting',endpoint:null,promptId:null,error:null}));
 busy=true;
 const message=$('#submission-message');
 $$('button[type="submit"],#compare-runs',form).forEach(b=>b.disabled=true);
 try{
  const results=await sendInOrder(jobs,async job=>{
    unsentLocalJobs.unshift(job);
    message.textContent=jobs.length===2?'Submitting '+job.name.slice(0,1)+'…':'Submitting once to ComfyUI…';
    try{
      const response=await station('jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(job)});
      const saved=await response.json();
      Object.assign(job,saved);
      unsentLocalJobs=unsentLocalJobs.filter(u=>u.id!==job.id);
      desktopJobs=[saved,...desktopJobs.filter(d=>d.id!==saved.id)];
    }catch(e){
      job.status=e.status>=400&&e.status<500?'Failed':'Submission unknown';
      job.error=e.message+(job.status==='Failed'?'':' Check Jobs before retrying.');
    }
    return job;
  });
  const accepted=results.filter(row=>row?.promptId).length;
  if(jobs.length===2)toast(accepted===2?'Both prompt IDs saved.':accepted===1?'A accepted. Check Jobs before retrying B.':'A not confirmed. B was not sent.');
  else if(results[0])toast(accepted?'Prompt ID saved.':results[0].error);
  if(form.isConnected&&results.some(Boolean))go(uiMode==='creator'?'activity':'jobs');
 }finally{
  busy=false;
  if(message)message.textContent='';
  $$('button[type="submit"],#compare-runs',form).forEach(b=>b.disabled=false);
  syncAvailability();updateJobs();
 }
}
let refreshing=false;
async function refreshJobs(silent=false){
 if(busy||refreshing)return;
 refreshing=true;
 try{
 const rows=await (await station('jobs')).json();
 if(busy)return;
 desktopJobs=rows;
 const ids=new Set(rows.map(j=>j.id));
 unsentLocalJobs=unsentLocalJobs.filter(j=>!ids.has(j.id));
 updateJobs();
 if(page==='overview')updateRecent();
 if(!silent)toast('Host records refreshed. Check Details for originals.');
 }catch(e){if(!silent)toast(e.message);}
 finally{refreshing=false;}
}
async function importBackup(){
 const files=await pick('.json,application/json');
 if(!files.length)return;
 try{
  const v=await readJSON(files[0]);
  if(!['comfy-station-v1','comfy-station-v2'].includes(v.schema)||!v.data||typeof v.data!=='object')
   throw new Error('Choose a Comfy Station workspace backup (v1 or v2).');
  checkPortable(v);
  const d=v.data;
  const planCount=v.schema==='comfy-station-v1'
   ?(Array.isArray(d.jobs)?d.jobs.filter(j=>j?.status==='Planned').length:0)
   :(Array.isArray(d.plans)?d.plans.length:0);
  const parts=[
   d.settings?'settings':null,
   d.checks?'checklist':null,
   Array.isArray(d.presets)&&d.presets.length?`${d.presets.length} preset(s)`:null,
   Array.isArray(d.prompts)&&d.prompts.length?`${d.prompts.length} prompt pair(s)`:null,
   Array.isArray(d.pins)&&d.pins.length?`${d.pins.length} pin(s)`:null,
   d.modelDefaults&&Object.keys(d.modelDefaults).length?`${Object.keys(d.modelDefaults).length} model default(s)`:null,
   Array.isArray(d.workflows)&&d.workflows.length?`${d.workflows.length} workflow(s)`:null,
   planCount?`${planCount} plan(s)`:null,
   Array.isArray(d.comparisons)&&d.comparisons.length?`${d.comparisons.length} comparison set(s)`:null,
  ].filter(Boolean);
  modal(`<p style="margin-top:16px">Merge ${esc(parts.join(', ')||'no records')} into server SQLite. Existing records with the same ID or name are kept untouched. Images are not included.</p><div class="button-row">${btn('Import & merge','confirm-import','primary')}</div>`,{title:'Import workspace'});
  $('[data-action="confirm-import"]').onclick=async()=>{
   try{
    const res=await workspaceClient.importWorkspace(v);
    $('#modal').close();
    toast('Workspace merged: '+formatImportSummary(res));
    render();
   }catch(err){
    toast('Import failed: '+err.message);
   }
  };
 }catch(e){toast(e.message);}
}
function jobDetails(id){
 const j=allJobs().find(x=>x.id===id);
 if(!j)return;
 const outputsHtml=(j.outputs||[]).map(o=>`<p><img loading="lazy" style="width:100%;max-height:48vh;object-fit:contain" alt="${esc(o.filename)}" src="/api/outputs/${encodeURIComponent(o.id)}/download"><a class="button-link" href="/api/outputs/${encodeURIComponent(o.id)}/download" download>Download original · ${esc(o.filename)}</a></p>`).join('');
 const techHtml=`${jobSummary(j)?`<p>${esc(jobSummary(j))}</p>`:''}${j.dependencies?`<p>${esc(j.dependencies)}</p>`:''}${j.promptId?`<p>Prompt ID: <code>${esc(j.promptId)}</code></p><div class="endpoint">${esc(j.endpoint||'GPU host')}</div>`:''}${j.checkedAt?`<p>Last checked: ${esc(new Date(j.checkedAt).toLocaleString())}</p>`:''}${j.modelVersions&&Object.keys(j.modelVersions).length?`<details><summary>Model versions</summary><p>File identity at submission. SHA-256 is shown when computed before submission.</p><pre>${esc(JSON.stringify({versions:j.modelVersions,sha256:j.modelHashes},null,2))}</pre></details>`:''}${j.graph?`<details class="section-space"><summary>Submitted / planned API graph</summary><pre>${esc(j.graphRaw||JSON.stringify(j.graph,null,2))}</pre></details>`:''}`;
 const studioButtons=`${j.graph||j.status==='Planned'?btn(studioValues(j.graph)?'Reuse settings':'Edit in API JSON','reuse-job',j.characterRun?'':'primary'):''}${j.graph?btn('Download workflow','download-job','','download'):''}`;
 const freeformJobDraft=uiMode==='creator'&&!j.characterRun?extractFreeformDraft({graph:j.graph}):null;
 const bodyHtml=uiMode==='creator'
  ? `${j.notes?`<p>${esc(j.notes)}</p>`:''}${jobDuration(j.durationMs)?`<p class="muted-small">Completed in ${esc(jobDuration(j.durationMs))}</p>`:''}${j.error?`<div class="hint amber">${esc(j.error)}</div>`:''}${outputsHtml}<div class="button-row">${j.characterRun?btn('Tweak in Create','reuse-quick-scene','primary'):freeformJobDraft?btn('Reuse prompt in Create','reuse-freeform-job','primary'):''}${j.desktopJob?'':btn(j.status==='Planned'?'Remove plan':'Remove unsent record','delete-job','','trash')}</div><details class="tech-details section-space"><summary>Technical details &amp; Power tools</summary><div class="detail-content">${techHtml}${studioButtons?`<div class="button-row">${studioButtons}</div>`:''}</div></details>`
  : `${jobSummary(j)?`<p>${esc(jobSummary(j))}</p>`:''}${j.notes?`<p>${esc(j.notes)}</p>`:''}${j.dependencies?`<p>${esc(j.dependencies)}</p>`:''}${j.promptId?`<p>Prompt ID: <code>${esc(j.promptId)}</code></p><div class="endpoint">${esc(j.endpoint||'GPU host')}</div>`:''}${j.checkedAt?`<p>Last checked: ${esc(new Date(j.checkedAt).toLocaleString())}</p>`:''}${jobDuration(j.durationMs)?`<p>Execution duration: ${esc(jobDuration(j.durationMs))}</p>`:''}${j.error?`<div class="hint amber">${esc(j.error)}</div>`:''}${outputsHtml}${j.modelVersions&&Object.keys(j.modelVersions).length?`<details><summary>Model versions</summary><p>File identity at submission. SHA-256 is shown when computed before submission.</p><pre>${esc(JSON.stringify({versions:j.modelVersions,sha256:j.modelHashes},null,2))}</pre></details>`:''}${j.graph?`<details class="section-space"><summary>Submitted / planned API graph</summary><pre>${esc(j.graphRaw||JSON.stringify(j.graph,null,2))}</pre></details>`:''}<div class="button-row">${j.characterRun?btn('Reuse in Quick Scene','reuse-quick-scene','primary'):''}${studioButtons}${j.desktopJob?'':btn(j.status==='Planned'?'Remove plan':'Remove unsent record','delete-job','','trash')}</div>${j.desktopJob?'':'<p class="muted-small">Removing a plan or unsent record does not cancel or delete any GPU host job.</p>'}`;
 modal(`<div class="flex between" style="margin-top:14px">${statusPill(j.status)}</div>${bodyHtml}`,{title:j.name});
 if($('[data-action="reuse-quick-scene"]'))$('[data-action="reuse-quick-scene"]').onclick=()=>{
  $('#modal').close();
  if(uiMode==='creator'){
   openCreatorSceneFromRun({runId:j.characterRun.runId,cellIndex:j.characterRun.n});
   createMode='character';
   go('create');
  }else{
   openQuickSceneFromRun({runId:j.characterRun.runId,cellIndex:j.characterRun.n});
   go('characters');
  }
 };
 if($('[data-action="reuse-freeform-job"]')&&freeformJobDraft)$('[data-action="reuse-freeform-job"]').onclick=()=>{
  $('#modal').close();
  openCreatorFreeformDraft(freeformJobDraft);
  createMode='freeform';
  go('create');
  toast('Loaded prompt into Freeform Image.');
 };
 if($('[data-action="reuse-job"]'))$('[data-action="reuse-job"]').onclick=()=>{
  $('#modal').close();
  const values=studioValues(j.graph);
  if(values){
   useSettings({...values,name:j.name,sourceVersions:j.modelVersions});
   go('studio');
   toast('Fixed seed loaded. Review before generating.');
   return;
  }
  go('generate');$('#job-name').value=j.name;$('#job-notes').value=j.notes||'';$('#api-json').value=j.graphRaw||(j.graph?JSON.stringify(j.graph,null,2):'');$('#workflow-notes').value=j.dependencies||'';
 };
 if($('[data-action="download-job"]'))$('[data-action="download-job"]').onclick=()=>j.graphRaw?downloadBlob(new Blob([j.graphRaw],{type:'application/json'}),`${j.name}.json`):downloadJSON(j.graph,`${j.name}.json`);
 if($('[data-action="delete-job"]'))$('[data-action="delete-job"]').onclick=async()=>{
  try{
   if(j.status==='Planned'&&workspaceState.plans.some(p=>p.id===id)){
    await workspaceClient.deletePlan(id);
    toast('Plan removed from server.');
   }else{
    unsentLocalJobs=unsentLocalJobs.filter(x=>x.id!==id);
    toast('Unsent record removed. GPU host queue unchanged.');
   }
   $('#modal').close();render();
  }catch(e){toast('Could not remove plan: '+e.message);}
 };
}
function bind(){
 bindPreferences(toast,next=>switchUiMode(next));
 $$('[data-ui-mode]').forEach(b=>b.onclick=()=>switchUiMode(b.dataset.uiMode));
 $$('[data-create-mode]').forEach(b=>b.onclick=()=>{
  if(createMode===b.dataset.createMode)return;
  createMode=b.dataset.createMode;
  render();
 });
 if($('#sessions-list'))loadSessions();
 if($('#catalog'))mountModels($('#catalog'),{station,esc,toast,workspace:workspaceClient,choose:m=>{chooseModel(m);go('studio');},browse:model=>{openLibrary(model);go('gallery');}});
 if($('#check-api'))$('#check-api').onclick=async()=>{
  const msg=$('#submission-message');
  try{
   const graphRaw=$('#api-json').value;
   const graph=checkPortable(validateWorkflow(JSON.parse(graphRaw)));
   const {issues}=await(await station('check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({graph,graphRaw})})).json();
   msg.textContent=issues.length?issues.join(' · '):'Node classes and known loader choices found. ComfyUI validates the complete graph at submission.';
  }catch(e){msg.textContent=e.message;}
 };
 if($('#live'))mountMonitor($('#live'),{station,esc,toast,refreshJobs});
 updateJobs();
 if(page==='overview')updateRecent();
 if($('#job-search')){
  $('#job-search').oninput=e=>{jobSearch=e.target.value;updateJobs();};
  $('#job-filter').onchange=e=>{jobFilter=e.target.value;updateJobs();};
 }
 $$('[data-open-comparison]').forEach(b=>b.onclick=()=>{
  const set=workspaceState.comparisons.find(c=>c.id===b.dataset.openComparison);
  if(set){openComparisonSet(set);go('studio');}
 });
 $$('[data-delete-comparison]').forEach(b=>b.onclick=async()=>{
  const set=workspaceState.comparisons.find(c=>c.id===b.dataset.deleteComparison);
  if(set&&confirm('Delete saved comparison set “'+set.name+'”?')){
   try{
    await workspaceClient.deleteComparison(set.id);
    toast('Comparison set removed.');
    render();
   }catch(e){toast('Could not delete comparison set: '+e.message);}
  }
 });
 if($('#library'))mountLibrary($('#library'),{station,esc,modal,toast,go,ico,creatorMode:uiMode==='creator',openGraph:(graph,graphRaw)=>{
  generationDraft={name:'Gallery variation',json:graphRaw||JSON.stringify(graph,null,2)};
  go('generate');
 },openQuickScene:({runId,cellIndex})=>{
  if(uiMode==='creator'){
   openCreatorSceneFromRun({runId,cellIndex});
   createMode='character';
   go('create');
  }else{
   openQuickSceneFromRun({runId,cellIndex});
   go('characters');
  }
 },openFreeform:draft=>{
  openCreatorFreeformDraft(draft);
  createMode='freeform';
  go('create');
  toast('Loaded prompt into Freeform Image.');
 }});
 syncAvailability();
 if(workspaceLoaded&&$('#studio'))loadStudio();
 $$('[data-nav]').forEach(b=>b.onclick=()=>go(b.dataset.nav));
 $$('[data-check]').forEach(i=>i.onchange=async()=>{
  const prev={...workspaceState.checks};
  const next={...prev,[i.dataset.check]:i.checked};
  try{
   await workspaceClient.saveChecks(next);
   render();
  }catch(e){
   i.checked=!i.checked;
   toast('Could not save checklist: '+e.message);
  }
 });
 $$('[data-use-workflow]').forEach(b=>b.onclick=()=>{const w=workspaceState.workflows.find(x=>x.id===b.dataset.useWorkflow);if(!w)return;go('generate');$('#api-json').value=w.graphRaw||JSON.stringify(w.graph,null,2);$('#workflow-select').value=w.id;$('#workflow-notes').value=w.notes||'';$('#job-name').value=w.name;});
 $$('[data-remove-workflow]').forEach(b=>b.onclick=async()=>{
  try{
   await workspaceClient.deleteWorkflow(b.dataset.removeWorkflow);
   toast('Workflow removed from server.');
   render();
  }catch(e){toast('Could not remove workflow: '+e.message);}
 });
 $$('[data-action]').forEach(b=>b.onclick=async()=>{const a=b.dataset.action;try{switch(a){
  case 'advanced':go('generate');break;
  case 'menu':toggleMenu(!$('.sidebar').classList.contains('open'));break;
  case 'new':go(uiMode==='creator'?'create':'studio');break;
  case 'connect':case 'connections':go('connections');break;
  case 'setup':go('setup');break;
  case 'settings':go('settings');break;
  case 'jobs':resetJobs();go('jobs');break;
  case 'test':await testConnection();break;
  case 'refresh-jobs':await refreshJobs();break;
  case 'refresh-sessions':await loadSessions();break;
  case 'logout':{
   await fetch('/api/auth/logout',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000)});
   enterAuthGate('Signed out.');
   break;
  }
  case 'logout-all':{
   if(!confirm('Sign out all devices and revoke every active session?'))return;
   await station('auth/logout-all',{method:'POST'});
   enterAuthGate('Signed out all devices.');
   break;
  }
  case 'export':{
   await loadWorkspace(true);
   const payload={schema:'comfy-station-v2',exportedAt:new Date().toISOString(),data:{settings:workspaceState.settings,checks:workspaceState.checks,presets:workspaceState.presets,prompts:workspaceState.prompts,pins:workspaceState.pins,modelDefaults:workspaceState.modelDefaults,workflows:workspaceState.workflows,plans:workspaceState.plans,comparisons:workspaceState.comparisons}};
   checkPortable(payload);
   downloadJSON(payload,'Comfy_Station_Workspace.json');
   break;
  }
  case 'import-backup':await importBackup();break;
  case 'import-legacy':{
   const legacy=scanLegacyBrowserStorage();
   if(!legacy.total){toast('No legacy browser items to import.');return;}
   const res=await workspaceClient.importWorkspace(legacy.payload);
   const msg='Legacy data merged: '+formatImportSummary(res)+'. You can clear legacy browser copies when ready.';
   if($('#legacy-status'))$('#legacy-status').textContent=msg;
   toast(msg);
   break;
  }
  case 'clear-legacy':{
   if(!confirm('Clear legacy browser localStorage keys? Server data, theme, and notification preferences will be kept.'))return;
   clearLegacyBrowserStorage();
   toast('Legacy browser copies cleared.');
   render();
   break;
  }
  case 'import-json':{const v=await getGraph();if(v)$('#api-json').value=JSON.stringify(v.graph,null,2);break;}
  case 'save-workflow':{
   const v=await getGraph();
   if(v){
    modal(`<form id="save-workflow-form"><div class="fields section-space"><div class="field full"><label for="wf-name">Workflow name</label><input id="wf-name" required maxlength="120" value="${esc(v.name)}"></div><div class="field full"><label for="wf-notes">Model / custom-node requirements</label><textarea id="wf-notes" placeholder="Exact checkpoint filename, required adapters, node versions…"></textarea></div></div><div class="button-row"><button type="submit" class="primary">Save workflow</button></div></form>`,{title:'Save API workflow',dismissOnBackdrop:false});
    $('#save-workflow-form').onsubmit=async e=>{
     e.preventDefault();
     try{
      checkPortable([v.graph,$('#wf-notes').value,$('#wf-name').value]);
      await workspaceClient.createWorkflow({name:$('#wf-name').value,notes:$('#wf-notes').value,graph:v.graph});
      $('#modal').close();render();toast('API workflow saved on server.');
     }catch(err){toast(err.message);}
    };
   }
   break;
  }
 }}catch(e){toast(e.message);}});
 if($('#settings-form'))$('#settings-form').onsubmit=async e=>{
  e.preventDefault();
  const values=new FormData(e.target);
  const next={};
  for(const key of Object.keys(defaults))next[key]=String(values.get(key)||'').trim();
  if(next.port&&(!/^\d+$/.test(next.port)||Number(next.port)<1||Number(next.port)>65535)){toast('Use a port between 1 and 65535.');return;}
  if(next.endpoint){try{normalizeEndpoint(next.endpoint,'http:');}catch(err){toast(err.message);return;}}
  try{
   checkPortable(next);
   await workspaceClient.saveSettings(next);
   toast('Workspace settings saved on server.');
   render();
  }catch(err){toast('Could not save settings: '+err.message);}
 };
 if($('#generate-form'))$('#generate-form').onsubmit=e=>{e.preventDefault();if(busy)return;submit(e.target,e.submitter?.value||'plan');};
 if($('#workflow-select'))$('#workflow-select').onchange=e=>{const w=workspaceState.workflows.find(x=>x.id===e.target.value);if(w){$('#api-json').value=w.graphRaw||JSON.stringify(w.graph,null,2);$('#workflow-notes').value=w.notes||'';}};
 if($('#help-search'))$('#help-search').oninput=e=>{helpSearch=e.target.value;const results=$('#help-results');if(results)results.innerHTML=troubleshootingResultsHtml(helpSearch);};
}
async function finishAuthenticatedBoot(){
 await loadWorkspace(true);
 if(authLocked())return;
 workspaceLoaded=true;
 render();
 testConnection(true);
 refreshJobs(true);
 pollAlerts();
}
async function bootstrap(){
 try{
  const r=await fetch('/api/auth/status',{signal:AbortSignal.timeout(10000),redirect:'error'});
  if(!r.ok)throw Error('Station HTTP '+r.status);
  const status=await r.json();
  authState={...authState,...status};
  authChecked=true;
  if(authState.authRequired&&!authState.authenticated){
   enterAuthGate(authNotice);
   return;
  }
  await finishAuthenticatedBoot();
 }catch(e){
  authChecked=false;
  $('#app').innerHTML=`<main class="auth-screen"><section class="card auth-card"><div class="auth-head"><img class="brand-mark" src="/station.svg" alt=""><div><h1>Comfy Station</h1><p>Could not check authentication status.</p></div></div><div class="hint amber" role="alert">${esc(e.message)}</div><div class="button-row">${btn('Retry','retry-boot','primary','refresh')}</div></section></main>`;
  $('[data-action="retry-boot"]').onclick=()=>bootstrap();
 }
}
bootstrap();
setInterval(()=>{if(!document.hidden&&!authLocked())testConnection(true);},12000);
setInterval(()=>{if(!document.hidden&&!authLocked()&&['jobs','overview','activity'].includes(page))refreshJobs(true);},5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!authLocked()){testConnection(true);refreshJobs(true);}});

function toggleMenu(open){
 if(!$('.sidebar')||!$('.shell'))return;
 $('.sidebar').classList.toggle('open',open);
 $('.mobile-menu').setAttribute('aria-expanded',String(open));
 $('.shell').inert=open;
 if(open)$('.sidebar .nav-item').focus();
 else $('.mobile-menu').focus();
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('.sidebar.open'))toggleMenu(false);});
matchMedia('(max-width:640px)').addEventListener('change',()=>{if($('.sidebar.open'))toggleMenu(false);});
setInterval(()=>{if(!authLocked())pollAlerts();},5000);
