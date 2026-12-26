/* Web build: gives the game the same window.claude.use('db' | 'room' | 'user') API it has inside Claude,
   backed by Supabase (anonymous sign-in, one `docs` table, Realtime for live updates and rooms). */
(()=>{
'use strict';
const SB_URL='https://pewffmbolxptxugdhjgg.supabase.co', SB_KEY='sb_publishable_TQJwMH1goOrUblzsbGe6ow_H4L-Fswn';
const sb=window.supabase.createClient(SB_URL,SB_KEY,{auth:{persistSession:true,autoRefreshToken:true,storageKey:'turf-auth'},realtime:{params:{eventsPerSecond:20}}});
const clone=o=>o==null?o:JSON.parse(JSON.stringify(o));
let uidP=null;
function ensureUser(){ if(!uidP) uidP=(async()=>{ let {data:{session}}=await sb.auth.getSession();
    if(!session){ const r=await sb.auth.signInAnonymously(); if(r.error) throw r.error; session=r.data.session; }
    return session.user.id; })().catch(e=>{ uidP=null; throw e; });
  return uidP; }
/* an expired login (phone asleep, app in the background) shows up as 401 / "JWT expired": refresh the session once and
   try again, instead of failing until the page is reloaded (2026-11-30: 臭貨 lost all players, roles and rankings this way) */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const isAuthErr=e=>!!e&&(e.status===401||e.code==='PGRST301'||e.code==='PGRST303'||/jwt|401|not authenticated|expired/i.test(String(e.message||'')));
let refreshing=null;
async function refreshAuth(){ if(!refreshing) refreshing=(async()=>{ try{ const r=await sb.auth.refreshSession(); if(r.error) throw r.error; }
    catch(e){ console.warn('refresh failed',e); /* never sign in as someone new here: the save belongs to the old account */ } })().finally(()=>{ setTimeout(()=>{ refreshing=null; },3000); });
  return refreshing; }
async function withAuth(fn){ let r=await fn(); if(r&&r.error&&isAuthErr(r.error)){ await refreshAuth(); r=await fn(); } return r; }
/* 'data/users/<uid>/save' -> save/<uid>; '<coll>/<id>' -> coll/id */
function key(path){ const p=String(path).split('/'); if(p[0]==='data'&&p[1]==='users'&&p[3]==='save') return ['save',p[2]]; return [p[0],p[1]]; }

/* ---------- db ---------- */
const CACHE=new Map();   // coll -> {rows: Map(id -> data), ready: Promise, subs: Set}
let live=null;
function startLive(){ if(live) return; /* only the shared collections: private saves and requests never need to reach other phones */
  live=sb.channel('docs-live').on('postgres_changes',{event:'*',schema:'public',table:'docs',filter:'coll=in.(players,blows,wchat,chat,gifts,flags,hits,gangs,npc,ban)'},ev=>{
    const row=ev.eventType==='DELETE'?ev.old:ev.new; if(!row||!row.coll) return; const c=CACHE.get(row.coll); if(!c) return;
    if(ev.eventType==='DELETE') c.rows.delete(row.id); else c.rows.set(row.id,row.data); notify(c); }).subscribe(); }
function notify(c){ if(c.t) return; c.t=setTimeout(()=>{ c.t=null; for(const s of c.subs) s.fire(); },80); }
async function loadColl(coll){ const rows=new Map(); for(let from=0;;from+=1000){
    const {data,error}=await withAuth(()=>sb.from('docs').select('id,data').eq('coll',coll).range(from,from+999)); if(error) throw error;
    for(const r of data) rows.set(r.id,r.data); if(data.length<1000) break; }
  return rows; }
function coll(name){ let c=CACHE.get(name); if(!c){ c={rows:new Map(),subs:new Set(),t:null}; CACHE.set(name,c);
    /* keeps trying (never gives up for good): a failed first load used to leave the game with no players at all */
    c.ready=(async()=>{ for(let i=0;;i++){ try{ await ensureUser(); startLive(); const rows=await loadColl(name); for(const [k,v] of rows) if(!c.rows.has(k)) c.rows.set(k,v); c.loaded=Date.now(); return; }
      catch(e){ console.warn('load '+name+' failed, retrying',e); if(isAuthErr(e)) await refreshAuth().catch(()=>{}); await sleep(Math.min(30000,2000*(i+1))); } } })(); }
  return c; }
/* back from the background: the live feed may have missed changes while the phone slept, so refresh the login and reload
   every shared collection that is open (merged in, then the game is told) */
let hiddenAt=0;
document.addEventListener('visibilitychange',async()=>{ if(document.hidden){ hiddenAt=Date.now(); return; } if(!hiddenAt||Date.now()-hiddenAt<45000) return; hiddenAt=0;
  try{ await sb.auth.getSession(); }catch(e){}
  if(live){ try{ await sb.removeChannel(live); }catch(e){} live=null; startLive(); }
  for(const [name,c] of CACHE){ if(!c.loaded) continue; try{ const rows=await loadColl(name); for(const id of [...c.rows.keys()]) if(!rows.has(id)) c.rows.delete(id); for(const [k,v] of rows) c.rows.set(k,v); c.loaded=Date.now(); notify(c); }catch(e){ console.warn('reload '+name,e); } } });
/* 2026-12-01: let the game pull one shared collection again (used while a 懸紅 card is open, in case the live feed missed a hit) */
window.__shimReload=async name=>{ const c=CACHE.get(name); if(!c||!c.loaded) return; try{ const rows=await loadColl(name); for(const id of [...c.rows.keys()]) if(!rows.has(id)) c.rows.delete(id); for(const [k,v] of rows) c.rows.set(k,v); c.loaded=Date.now(); notify(c); }catch(e){ console.warn('reload '+name,e); } };
function query(name,wh){
  const q={ where:(f,op,v)=>query(name,[...wh,[f,op,v]]), orderBy:()=>q, limit:()=>q,
    onSnapshot(cb,err){ const c=coll(name); const match=d=>wh.every(([f,op,v])=>{ const x=d&&d[f]; return op==='=='?x===v:op==='array-contains'?Array.isArray(x)&&x.includes(v):true; });
      const sub={fire(){ try{ cb({docs:[...c.rows].filter(([,d])=>match(d)).map(([id,d])=>({id,data:()=>clone(d)}))}); }catch(e){ console.error(e); } }};
      c.subs.add(sub); c.ready.then(()=>sub.fire(),e=>{ c.subs.delete(sub); if(err) err(e); }); return ()=>c.subs.delete(sub); } };
  return q; }
const db={
  collection:name=>query(name,[]),
  doc(path){ const [c,id]=key(path); return {
    async ver(){ await ensureUser(); const {data,error}=await withAuth(()=>sb.from('docs').select('w:data->>w').eq('coll',c).eq('id',id).maybeSingle()); if(error) throw error; return data?{w:data.w}:null; },
    async get(){ await ensureUser(); const {data,error}=await withAuth(()=>sb.from('docs').select('data').eq('coll',c).eq('id',id).maybeSingle()); if(error) throw error; return {exists:!!data,data:()=>data?clone(data.data):undefined}; },
    async set(v){ await ensureUser(); const d=clone(v); const {error}=await withAuth(()=>sb.from('docs').upsert({coll:c,id,data:d})); if(error) throw error; const cc=CACHE.get(c); if(cc){ cc.rows.set(id,d); notify(cc); } },
    async delete(){ await ensureUser(); const {error}=await withAuth(()=>sb.from('docs').delete().eq('coll',c).eq('id',id)); if(error) throw error; const cc=CACHE.get(c); if(cc){ cc.rows.delete(id); notify(cc); } } }; } };

/* ---------- rooms: Realtime presence ---------- */
const MYKEY=Math.random().toString(36).slice(2,12);
function makeRoom(name){ let uid=null, peersCb=null, errCb=null, last={}, ok=false;
  /* friend rooms (f<uid>) are private: the server only lets the owner and people on the owner's friend list in */
  const ch=sb.channel('room:'+name,{config:{private:/^f[0-9a-f-]{36}$/.test(name),presence:{key:MYKEY},broadcast:{self:false}}});
  const handlers={};
  const emitPeers=()=>{ if(!peersCb) return; const st=ch.presenceState(); const peers=[];
    for(const [k,metas] of Object.entries(st)){ const m=metas[metas.length-1]||{}; peers.push({peer:k,isMe:k===MYKEY,kind:'user',presence:m.p||{},by:m.by||null}); }
    try{ peersCb({peers}); }catch(e){ console.error(e); } };
  ch.on('presence',{event:'sync'},emitPeers).on('broadcast',{event:'*'},m=>{ const h=handlers[m.event]; if(h) h.forEach(f=>{ try{ f(m.payload,{}); }catch(e){} }); });
  /* A dropped connection (phone asleep, weak signal, token refresh) is NOT the end of a room: the Supabase client
     rejoins on its own and we re-send our presence when it does. Only a real "you may not read this room"
     (someone not on the owner's friend list) closes the room for good and tells the game, so it stops asking. */
  let gone=false;
  const ready=new Promise(res=>ch.subscribe((st,err)=>{ if(gone) return;
    if(st==='SUBSCRIBED'){ ok=true; res(true); if(Object.keys(last).length){ if(typeof last.at==='number') last={...last,at:Date.now()}; ch.track({p:last,by:uid}).catch(()=>{}); } return; }
    if(st==='CHANNEL_ERROR'||st==='TIMED_OUT'){ ok=false; const msg=String(err&&err.message||err||st);
      if(/permission|unauthori/i.test(msg)&&!/jwt|token|expired/i.test(msg)){ gone=true; ROOMS.delete(room); sb.removeChannel(ch).catch(()=>{}); if(errCb) errCb(new Error('denied')); } } }));
  ensureUser().then(u=>uid=u,()=>{});
  const room={
    onPeers(cb,err){ peersCb=cb; errCb=err||null; setTimeout(emitPeers,0); return ()=>{ peersCb=null; }; },
    async presence(p){ last=p||{}; if(gone) return; await ready; if(ok) await ch.track({p:last,by:uid}); },
    emit(topic,data){ return ready.then(()=>ch.send({type:'broadcast',event:topic,payload:data})); },
    on(topic,fn){ (handlers[topic]=handlers[topic]||new Set()).add(fn); return ()=>handlers[topic].delete(fn); },
    async leave(){ gone=true; ROOMS.delete(room); try{ await ch.untrack(); }catch(e){} await sb.removeChannel(ch); },
    get live(){ return ok&&!gone; },
    join:n=>Promise.resolve(makeRoom(n)) };
  ROOMS.add(room); return room; }
const ROOMS=new Set();
/* back from the background: wake the socket at once instead of waiting for its heartbeat to notice it died */
document.addEventListener('visibilitychange',()=>{ if(document.hidden) return; try{ if(!sb.realtime.isConnected()) sb.realtime.connect(); }catch(e){} });
let lobby=null;

const user={ id:()=>ensureUser(), can:async()=>true, signedIn:async()=>{ try{ await ensureUser(); return true; }catch(e){ return false; } } };
window.claude={ async use(name){
  try{ await ensureUser(); }catch(e){ console.warn('sign-in failed, single player',e); return null; }
  if(name==='db') return db; if(name==='user') return user; if(name==='room') return lobby||(lobby=makeRoom('lobby'));
  return null; } };
/* account: bind an email + password to the anonymous player, log in elsewhere, reset a forgotten password */
const HOME=location.origin+location.pathname;
let recovery=false; sb.auth.onAuthStateChange(ev=>{ if(ev==='PASSWORD_RECOVERY') recovery=true; });
const acct={
  async status(){ try{ await ensureUser(); }catch(e){ return null; } const {data}=await sb.auth.getUser(); const u=data&&data.user; if(!u) return null;
    return {id:u.id,anon:!!u.is_anonymous,email:u.email||'',pending:u.new_email||'',hasPw:!!(u.user_metadata&&u.user_metadata.pw)}; },
  async bindEmail(email){ const r=await sb.auth.updateUser({email},{emailRedirectTo:HOME}); return r.error?r.error.message:null; },
  async setPassword(pw){ const r=await sb.auth.updateUser({password:pw,data:{pw:1}}); return r.error?r.error.message:null; },
  async login(email,pw){ const r=await sb.auth.signInWithPassword({email,password:pw}); return r.error?r.error.message:null; },
  async reset(email){ const r=await sb.auth.resetPasswordForEmail(email,{redirectTo:HOME}); return r.error?r.error.message:null; },
  get recovery(){ return recovery; }, doneRecovery(){ recovery=false; } };
/* friend trades: every step goes through the server (see sql/trades.sql) */
const rpc=async(fn,args)=>{ await ensureUser(); const {data,error}=await withAuth(()=>sb.rpc(fn,args)); if(error) throw new Error(error.message); return data; };
const trade={
  open:other=>rpc('trade_open',{p_other:other}),
  set:(id,ids,cash)=>rpc('trade_set',{p_id:id,p_items:ids,p_cash:Math.max(0,Math.round(cash||0))}),
  ok:id=>rpc('trade_ok',{p_id:id}), cancel:id=>rpc('trade_cancel',{p_id:id}), got:id=>rpc('trade_got',{p_id:id}),
  async get(id){ await ensureUser(); const {data,error}=await withAuth(()=>sb.from('trades').select('*').eq('id',id).maybeSingle()); if(error) throw new Error(error.message); return data; },
  async mine(){ const uid=await ensureUser(); const {data,error}=await withAuth(()=>sb.from('trades').select('*').or(`a.eq.${uid},b.eq.${uid}`).in('st',['open','done']).gte('updated',new Date(Date.now()-7*86400000).toISOString()).order('id',{ascending:false}).limit(20)); if(error) throw new Error(error.message); return data||[]; } };
/* 字頭倉庫: the server holds the pieces (see sql/gstore.sql) */
const gstore={
  info:()=>rpc('gs_info',{}), put:iid=>rpc('gs_put',{p_iid:iid}), vault:item=>rpc('gs_vault',{p_item:item}),
  req:id=>rpc('gs_req',{p_id:id}), unreq:id=>rpc('gs_unreq',{p_id:id}), give:(id,to)=>rpc('gs_give',{p_id:id,p_to:to}), got:ids=>rpc('gs_got',{p_ids:ids}),
  async list(gid,ep){ await ensureUser(); const {data,error}=await withAuth(()=>sb.from('gstore').select('*').eq('gid',gid).eq('ep',ep).or(`st.in.(in,req),out_at.gte.${new Date(Date.now()-7*86400000).toISOString()}`).order('id',{ascending:false}).limit(250)); if(error) throw new Error(error.message); return data||[]; },
  async mine(){ const uid=await ensureUser(); const {data,error}=await withAuth(()=>sb.from('gstore').select('*').eq('to_uid',uid).eq('st','out').eq('got',false).limit(20)); if(error) throw new Error(error.message); return data||[]; } };
/* one ping per Hong Kong day the game is open: the server keeps act(uid, day) for retention numbers */
const markActive=lv=>rpc('mark_active',{p_lv:Math.round(lv||1)});
/* 流水帳上載（events 表：玩家只可以寫自己嘅，唔可以睇改刪）。一批壞咗（格式唔啱）就跳過，唔好卡死條隊 */
const evlog=async rows=>{ try{ const uid=await ensureUser(); const {error}=await sb.from('events').insert(rows.map(r=>({uid,ct:r.t,k:r.k,d:r.d,v:r.v})));
    if(!error) return true; if(isAuthErr(error)){ await refreshAuth(); return false; } return /^(23|22)/.test(String(error.code||'')); }catch(e){ return false; } };
window.__web={sb,acct,trade,gstore,markActive,evlog};
})();
