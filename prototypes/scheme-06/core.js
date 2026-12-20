'use strict';
// All changes belong to this open page. No network or credential storage.
const data = JSON.parse(JSON.stringify(window.ORBIT_MOCK));
const {jobs, plugins, proxies, passkeys, notifications, meta, notifyPolicyLabels: policies} = data;
const icons = window.ORBIT_ICONS;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const I = (name, size=16) => name ? icons[name](size) : '';
const job = id => jobs.find(j => j.id === id);
const plugin = id => plugins.find(p => p.id === id);
const proxy = id => proxies.find(p => p.id === id);
const defaultProxy = () => proxies.find(p => p.isDefault);
const notes = {on_fail:'失败提醒', on_success:'成功提醒',always:'全部通知',silent:'静默'};
const states = {ok:'正常',running:'运行中',queued:'排队中',need_action:'需介入',failed:'失败',disabled:'已停用',idle:'待执行',cancelled:'已取消'};
const glyph = id => ({'115_anniversary':'layers',nodeseek:'globe',dian115:'zap',nexusphp_pt:'shield',hhpt:'orbit',ehentai:'eye',tieba:'command'})[id] || 'code';
const nowBase = Date.parse(meta.serverTime.replace(' ','T')+'Z');
const now = () => new Date(nowBase + performance.now());
const stamp = () => now().toISOString().slice(0,19).replace('T',' ');
const clock = () => stamp().slice(11);
const dateAgo = n => new Date(+now()-86400000*n).toISOString().slice(0,10);
const duration = r => r.lastDurationSec == null ? '—' : r.lastDurationSec.toFixed(1)+' s';
const state = j => !j.enabled ? 'disabled' : j.live?.status || j.status;
const badge = s => `<span class="badge ${s}"><i class="dot"></i>${states[s]}</span>`;
const statusOf = j => badge(state(j));
const count = s => jobs.filter(j=>state(j)===s).length;
const button = (act,label,icon='',cls='',id='',attr='') => `<button type="button" data-act="${act}" data-id="${esc(id)}" class="${cls}" ${attr}>${I(icon)}${esc(label)}</button>`;
const ib = (act,label,icon,id='',cls='',attr='') => button(act,'',icon,'icon '+cls,id,`title="${label}" aria-label="${label}" ${attr}`);
const opt = (obj,value) => Object.entries(obj).map(([k,v])=>`<option value="${esc(k)}" ${value===k?'selected':''}>${esc(v)}</option>`).join('');
const listMap = list => Object.fromEntries(list.map(x=>[x.id,x.name]));
const field = (title,control) => `<label class="field"><span>${title}</span>${control}</label>`;
const input = (name,value='',attrs='') => `<input name="${name}" value="${esc(value)}" ${attrs}>`;
const select = (name,items,value) => `<select name="${name}">${opt(items,value)}</select>`;
const check = (name,label,value) => `<label class="check"><input type="checkbox" name="${name}" ${value?'checked':''}><span>${esc(label)}</span></label>`;
const submit = (label,icon='check',cls='primary') => `<button type="submit" class="${cls}">${I(icon)}${label}</button>`;
const toggle = j => button('toggle','', '', 'switch',j.id,`role="switch" aria-checked="${j.enabled}" aria-label="${j.enabled?'停用':'启用'} ${esc(j.name)}" title="${j.enabled?'停用':'启用'}"`);
const play = (j,full=false) => {
  const locked = !j.enabled || j.live;
  const label = !j.enabled?'请先启用':j.live?states[state(j)]:'立即执行';
  return full ? button('run',label,'play','primary',j.id,locked?'disabled':'') : ib('run',label,'play',j.id,'play',locked?'disabled':'');
};
const rescue = j => ib('rescue','会话急救','qr',j.id,state(j)==='need_action'?'attention':'',j.live?'disabled':'');
const search = {q:'',status:'',group:''};
const visibleJobs = () => jobs.filter(j => (!search.status || state(j)===search.status || search.status==='issue' && ['failed','need_action'].includes(state(j))) &&
  (!search.group || (search.group==='browser')===j.needsBrowser) &&
  [j.name,j.pluginName,j.pluginId,proxy(j.proxyId).name].join(' ').toLowerCase().includes(search.q.trim().toLowerCase()));
const filters = () => `<div class="filters"><label class="find">${I('search')}${input('search',search.q,'type="search" aria-label="搜索实例" placeholder="搜索实例或插件"')}</label>
<select aria-label="状态筛选" name="status">${opt({'':'全部状态',issue:'需处理',...Object.fromEntries(Object.entries(states).filter(([k])=>k!=='cancelled'))},search.status)}</select>
<select aria-label="通道筛选" name="group">${opt({'':'全部通道',browser:'浏览器',http:'纯 HTTP'},search.group)}</select></div>`;
const createJob = () => button('createJob','新增实例','plus','primary');
const noJobs = () => `<div class="empty">${I('search',22)} 没有匹配的实例${button('clear','清空筛选')}</div>`;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let page = 'home', locked = false, themeDark = false, seq=0;
const navItems = [['home','任务总览','layers'],['code','插件工作台','code'],['proxy','代理池','globe'],['notify','通知','bell'],['security','安全','shield']];
const logo = () => `<div class="brand">${I('orbit',34)}Orbit</div>`;
function transition(update){
  if(document.startViewTransition && !reduce.matches) document.startViewTransition(update);
  else update();
}
function render(){
  editorSize?.disconnect();
  if(locked) return login();
  document.title = 'Orbit · '+(page==='home'?skin.title:navItems.find(n=>n[0]===page)[1]);
  $('#app').innerHTML = `<header><div class="wrap head">${logo()}<nav>${navItems.map(([id,label,icon])=>button('nav',id==='home'?skin.nav:label,id==='home'?skin.icon:icon,page===id?'current':'',id,page===id?'aria-current="page"':'')).join('')}</nav>
    <div class="utilities">${skin.tools()}${ib('lock','锁定','lock')}</div></div></header>
    <main class="wrap ${page}">${page==='home'?skin.home():`<div class="smallQueue"></div>${({code:workbench,proxy:proxyPool,notify:notifyForm,security:security})[page]()}`}</main>`;
  updateQueue();
  if(page==='home' && $('main.home')) skin.refresh();
  if(page==='code') paintEditor();
  tick();
}
function goto(target){
  transition(()=>{page=target;render();window.scrollTo(0,0)});
}
function tick(){
  if(locked) return;
  $$('time.live').forEach(el=>el.textContent=clock());
  skin.tick?.();
}
function login(){
  document.title='Orbit';
  $('#feedback').textContent='';
  $('#app').innerHTML=`<main class="login"><section>${logo()}<p>${meta.domain}</p>
    ${button('unlock','使用通行密钥登录','key','primary')}
    <details><summary>使用一次性恢复链接 / CLI 登录码</summary>
    <form data-form="recover">${input('recovery','','required aria-label="登录码" placeholder="粘贴链接或输入登录码"')} ${submit('验证登录')}</form></details>
    <output role="status"></output></section></main>`;
}
function unlock(){
  const out=$('.login output');
  if(out.textContent) return;
  out.textContent='正在验证身份…';
  $$('.login button').forEach(b=>b.disabled=true);
  setTimeout(()=>transition(()=>{locked=false;render()}),650);
}
let toastTimer;
function toast(message,local=true){
  if(locked) return;
  const root=local?$$('dialog[open]').at(-1):null;
  const out=root?$('.message',root):$('#feedback');
  if(!out) return;
  out.textContent=message;
  if(!root){
    clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>out.textContent='',3000);
  }
}
function modal(title,content,cls=''){
  const el=document.createElement('dialog');
  el.className=cls;
  el.setAttribute('closedby','any');
  el.setAttribute('aria-label',title);
  el.innerHTML=`<div class="modalhead"><h2>${esc(title)}</h2>${ib('close','关闭','close')}</div>
    <div class="dialogbody">${content}</div><div class="message" role="status"></div>`;
  document.body.append(el);
  const outside=e=>{
    const r=el.getBoundingClientRect();
    return e.target===el && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom);
  };
  let down=false;
  el.onpointerdown=e=>down=outside(e);
  el.onpointerup=e=>{if(down && outside(e)) el.close()};
  el.onclose=()=>setTimeout(()=>el.remove(),210);
  el.showModal();
  return el;
}
function confirmAction(title,description,action,verb='确认删除'){
  const d=modal(title,`<p>${esc(description)}</p><div class="actions">${button('close','取消')}${button('accept',verb,'','danger')}</div>`,'confirm');
  $('[data-act=accept]',d).onclick=()=>{d.close();action()};
}
function lightbox(src){
  modal('现场截图',`<img src="${src}" alt="执行现场">`,'lightbox');
}

// Use the mock server's wall clock for five-field Cron schedules.
function nextRun(expression){
  const parts=expression.trim().split(/\s+/);
  if(parts.length!==5) return;
  const fields=parts.map((str,i)=>{
    const [lo,hi]=[[0,59],[0,23],[1,31],[1,12],[0,7]][i];
    const set=new Set();
    for(const token of str.split(',')){
      const m=/^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(token);
      if(!m || (m[1]==='*' && m[2])) return;
      const start=m[1]==='*'?lo:+m[1], end=m[2]?+m[2]:m[1]==='*'||m[3]?hi:start, step=+(m[3]||1);
      if(start<lo || end>hi || end<start || !step) return;
      for(let v=start;v<=end;v+=step) set.add(i===4?v%7:v);
    }
    return [...set].sort((a,b)=>a-b);
  });
  if(fields.some(v=>!v)) return;
  const [mins,hrs,days,months,week]=fields, base=now();
  for(let delta=0;delta<2922;delta++){
    const d=new Date(+base+delta*86400000);
    if(!months.includes(d.getUTCMonth()+1)) continue;
    const day=days.includes(d.getUTCDate()), weekday=week.includes(d.getUTCDay());
    if(parts[2]==='*'||parts[4]==='*' ? !(day&&weekday) : !(day||weekday)) continue;
    for(const h of hrs) for(const m of mins){
      d.setUTCHours(h,m,0,0);
      if(d>base) return (delta===0?'今天':delta===1?'明天':d.toISOString().slice(0,10))+' '+d.toISOString().slice(11,16);
    }
  }
}
const nextLabel=j=>!j.enabled?'已停用':j.status==='need_action'?'冷却中':j.nextRunAt;
const queue=[];
let active=null;
function queueText(){
  return `<span class="slot">${I('globe')}浏览器 <b>${active?1:0}/1</b> ${active?esc(active.name):'空闲'}</span><span class="pending">排队 ${queue.length}${queue.length?' · '+queue.map(j=>esc(j.name)).join(' → '):''}</span>`;
}
function updateQueue(){
  $$('.smallQueue').forEach(el=>el.innerHTML=queueText());
  $$('.queue').forEach(el=>el.innerHTML=skin.queue());
}
function refresh(){
  if(locked) return;
  updateQueue();
  if(page==='home' && $('main.home')) skin.refresh();
  $$('dialog.detail[open]').forEach(d=>refreshDetail(d));
}
const flow=[];
function record(j,entry){
  j.history.unshift(entry);
  flow.unshift({j,entry});
}
function addLine(entry,text,level='INFO'){
  entry.logs.push(clock()+' ['+level+'] '+text);
  if(locked) return;
  if(page==='home' && $('main.home')) skin.stream?.();
  $$('dialog.detail[open]').forEach(d=>{if(d.entry===entry) drawLogs(d)});
}
function init(){
  for(const j of jobs){
    j.history=[];
    j.status=j.enabled?j.status:'ok';
    const last=j.enabled?6:5;
    for(let i=0;i<last;i++){
      const status=j.streak7d[i];
      const date=dateAgo(6-i), result=states[status];
      j.history.unshift({lastRunAt:date,status,summary:'当日记录 · '+result,logs:[date+' [ARCHIVE] '+j.pluginId+' · '+result]});
    }
    const {lastRunAt,lastDurationSec,status,summary,logs,screenshot}=j;
    const entry={lastRunAt,lastDurationSec,status,summary,logs,screenshot};
    record(j,entry);
    if(j.id===meta.browserQueue.activeJobId){
      active=j;
      j.status='idle';
      j.live=entry;
      entry.lastRunAt=clock();
      continueRun(j,true);
    }
  }
  flow.sort((a,b)=>a.j===active?-1:b.j===active?1:(b.entry.lastRunAt.startsWith('昨天')?'':b.entry.lastRunAt).localeCompare(a.entry.lastRunAt.startsWith('昨天')?'':a.entry.lastRunAt));
  for(const id of meta.browserQueue.queuedJobIds) run(job(id));
  render();
  setInterval(tick,1000);
}
function run(j){
  if(!j.enabled) return toast('请先启用实例');
  if(j.live) return toast(j.name+' · '+states[state(j)]);

  const waiting=j.needsBrowser && active;
  const entry={status:waiting?'queued':'running',lastRunAt:clock(),logs:[],summary:waiting?'正在等待浏览器槽位':'正在启动任务'};
  j.live=entry;
  record(j,entry);
  if(waiting){
    queue.push(j);
    addLine(entry,'已加入浏览器队列 · 前方 '+queue.length+' 个任务');
    refresh();
  }else continueRun(j);
}
function continueRun(j,resumed=false){
  const entry=j.live;
  if(j.needsBrowser) active=j;
  entry.status='running';
  entry.summary='正在运行 · '+j.engine;
  const started=performance.now()-(resumed?12000:0);
  const lines=[
    (j.needsBrowser?'获取浏览器槽位 1/1':'纯 HTTP · 无需排队')+' · '+j.engine,
    '载入 '+j.pluginId+' v'+plugin(j.pluginId).version+' · '+proxy(j.proxyId).name,
    '会话有效，正在提交请求',
    '收到响应 · HTTP 200，正在核对结果'
  ];
  if(j.status==='need_action') lines.splice(2,2,'检查会话有效期，等待身份确认');
  if(resumed) lines.splice(0,2,'浏览器就绪，正在读取页面');
  const delay=resumed?1700:j.needsBrowser?1000:550;
  function step(){
    if(j.live!==entry) return;
    if(lines.length){
      addLine(entry,lines.shift());
      entry.timer=setTimeout(step,delay);
      return;
    }
    const elapsed=(performance.now()-started)/1000;
    if(j.status==='need_action'){
      Object.assign(entry,{status:'need_action',summary:'会话已过期，请先通过会话急救恢复登录',lastDurationSec:elapsed});
      addLine(entry,entry.summary+' · 已停止本次执行','WARN');
      Object.assign(j,{live:null,lastRunAt:'今天 '+clock().slice(0,5),lastDurationSec:elapsed,summary:entry.summary});
      release(j);refresh();return;
    }
    const result=({hhpt:'连续签到第 42 天，+180 魔力',dian115:'签到成功，今日积分已领取',nodeseek:'签到成功，会话已更新',tieba:'已签到 28 / 28 个贴吧',ehentai:'今日活跃奖励已领取',nexusphp_pt:'签到成功，魔力值已同步','115_anniversary':'今日报名已完成'})[j.pluginId] || '任务执行成功';
    Object.assign(entry,{status:'ok',summary:result,lastDurationSec:elapsed});
    addLine(entry,result+' · '+duration(entry)+(j.needsBrowser?' · 已释放浏览器':''));
    Object.assign(j,{live:null,status:'ok',lastRunAt:'今天 '+clock().slice(0,5),lastDurationSec:elapsed,summary:result,nextRunAt:nextRun(j.cron),screenshot:null});
    j.streak7d[6]='ok';
    release(j);
    refresh();
  }
  entry.timer=setTimeout(step,resumed?delay:0);
  refresh();
}
function release(j){
  if(active===j){
    active=null;
    if(queue.length) continueRun(queue.shift());
  }else if(queue.includes(j)) queue.splice(queue.indexOf(j),1);
}
function cancel(j){
  if(!j.live) return;
  clearTimeout(j.live.timer);
  Object.assign(j.live,{status:'cancelled',summary:'执行已取消'});
  addLine(j.live,'已取消任务','WARN');
  if(j.status==='idle') Object.assign(j,{summary:'任务已取消，等待下一次执行',lastRunAt:'—',lastDurationSec:null});
  j.live=null;
  release(j);
}
function setEnabled(j){
  j.enabled=!j.enabled;
  if(!j.enabled) cancel(j);
  else j.nextRunAt=nextRun(j.cron);
  j.streak7d[6]=state(j);
  refresh();
  toast(j.name+(j.enabled?' 已启用':' 已停用'));
}
function logLine(line){
  const match=/^(.+?) \[(\w+)\] (.*)$/.exec(line);
  return match?`<div class="line"><time>${esc(match[1])}</time> <b class="${match[2]}">${match[2]}</b> <span>${esc(match[3])}</span></div>`:`<div>${esc(line)}</div>`;
}
function jobFields(j){
  return `<div class="jobfields">${field('Cron 表达式',input('cron',j.cron,'required autocomplete="off"'))}
   ${field('出口代理',select('proxyId',listMap(proxies),j.proxyId))}
   ${field('通知策略',select('notifyPolicy',policies,j.notifyPolicy))}</div>`;
}
function createInstance(){
  const p=plugins[0];
  modal('新增实例',`<form data-form="createJob" class="stack">
    ${field('插件模板',select('pluginId',listMap(plugins),p.id))}
    ${field('实例名称',input('name','','required maxlength="45" placeholder="例如，工作账号"'))}
    ${jobFields({cron:p.defaultCron,proxyId:defaultProxy().id,notifyPolicy:'on_fail'})}
    <div class="actions">${submit('创建实例','plus')}</div></form>`);
}
function saveJob(form,f,d){
  const cron=f.cron.trim(), nextRunAt=nextRun(cron);
  if(!nextRunAt) return toast('请检查 Cron 的分、时、日、月、周五个字段');
  const settings={cron,nextRunAt,proxyId:f.proxyId,notifyPolicy:f.notifyPolicy};
  if(form.dataset.form==='createJob'){
    const p=plugin(f.pluginId), name=f.name.trim();
    if(!name||jobs.some(j=>j.name===name)) return toast('请使用不同的实例名称');
    const j={...settings,id:'instance-'+(++seq),pluginId:p.id,pluginName:p.name,needsBrowser:p.needsBrowser,engine:p.defaultEngine,
      name,enabled:true,status:'idle',summary:'尚无执行记录',streak7d:Array(7).fill('idle'),history:[],lastRunAt:'—'};
    jobs.push(j);
    Object.assign(search,{q:'',status:'',group:''});
    skin.select?.(j);
    d.close();render();
    $('[data-job="'+j.id+'"]')?.scrollIntoView({block:'nearest'});
    toast('已创建 '+name);
  }else{
    Object.assign(job(d.dataset.id),settings);
    d.close();refresh();toast('实例设置已保存');
  }
}

function detail(j,entry=j.history[0]){
  const d=modal(j.name,`<div class="identity"><div>${esc(j.pluginName)}<small>${esc(j.pluginId)} · ${esc(j.engine)}</small></div><div class="state"></div></div>
    <div class="metrics"></div>
    <form class="stack" data-form="updateJob">${jobFields(j)}
      <div class="actions">${button('removeJob','删除实例','trash','quiet red',j.id)}${submit('保存设置')}</div>
    </form>
    <div class="history"><h3>执行历史</h3><select name="history" aria-label="选择执行记录"></select></div>
    <section class="result"></section><div class="logs" aria-live="polite"></div>`,'detail');
  d.dataset.id=j.id;
  d.entry=entry;
  refreshDetail(d);
}
function refreshDetail(d){
  const j=job(d.dataset.id);
  if(!j) return;
  $('.state',d).innerHTML=statusOf(j);
  $('.metrics',d).innerHTML=`<span>下次执行 <b>${nextLabel(j)}</b></span><span>上次耗时 <b>${duration(j)}</b></span><span>${j.needsBrowser?'浏览器':'纯 HTTP'}</span>`;
  $('[name=history]',d).innerHTML=j.history.map((r,i)=>`<option value="${i}" ${d.entry===r?'selected':''}>${r.lastRunAt} · ${states[r.status]}${r.lastDurationSec!=null?' · '+duration(r):''}</option>`).join('') || '<option>暂无记录</option>';
  drawLogs(d);
}
function drawLogs(d){
  const r=d.entry;
  if(!r) return;
  $('.result',d).innerHTML=`<p>${esc(r.summary)}</p>${r.screenshot?`<button type="button" class="thumb" data-act="shot" aria-label="查看现场截图"><img src="${r.screenshot}" alt="现场截图">${I('eye')}</button>`:''}`;
  const box=$('.logs',d);
  box.innerHTML=r.logs.map(logLine).join('');
  box.scrollTop=box.scrollHeight;
}
function removeInstance(j,d){
  confirmAction('删除实例','确认删除「'+j.name+'」及其全部执行记录？',()=>{
    d.close();cancel(j);
    jobs.splice(jobs.indexOf(j),1);
    for(let i=flow.length-1;i>=0;i--) if(flow[i].j===j) flow.splice(i,1);
    render();toast('实例已删除');
  });
}

function openRescue(j,method='qr'){
  if(j.live) return toast('请等待本次执行结束');
  const d=modal('会话急救',`<p class="muted">${esc(j.name)}</p>
    <div class="tabs">${[['qr','扫码登录'],['sms','短信 / 2FA'],['cookie','粘贴 Cookie']].map(([key,title])=>button('authTab',title,'','',key)).join('')}</div>
    <form class="stack" data-form="rescue"></form>`,'auth');
  d.dataset.id=j.id;
  authTab(d,method);
}
function authTab(d,key){
  $$('[data-act=authTab]',d).forEach(b=>b.classList.toggle('active',b.dataset.id===key));
  d.dataset.method=key;
  $('.message',d).textContent='';
  $('form',d).innerHTML=({
    qr:`<div class="qr">${data.qrSvg}</div>${field('终端槽位',select('slot',{tv:'tv · 电视端',wechatmini:'wechatmini · 微信小程序',alipaymini:'alipaymini · 支付宝小程序'},'tv'))}${submit('模拟扫码确认','qr')}`,
    sms:field('短信或 2FA 验证码',input('otp','','inputmode="numeric" autocomplete="one-time-code" placeholder="6 位数字" maxlength="6" required'))+submit('确认提交'),
    cookie:field('会话 Cookie','<textarea name="cookie" required rows="5" placeholder="UID=…; CID=…"></textarea>')+submit('校验并保存')
  })[key];
}
function restore(d,f){
  const j=job(d.dataset.id), key=d.dataset.method;
  if(key==='sms'&&!/^\d{6}$/.test(f.otp)) return toast('请输入 6 位数字');
  if(key==='cookie'){
    const parts=f.cookie.split(';').filter(v=>v.trim());
    if(!parts.length || parts.some(v=>!/^\s*[^;\s=]+=[^;\s]+\s*$/.test(v))) return toast('请填写有效的 Cookie，使用分号分隔键值对');
  }
  $$('form button, .tabs button, select',d).forEach(b=>b.disabled=true);
  toast(key==='qr'?'已扫码，正在确认…':'正在校验…');
  setTimeout(()=>{
    if(!d.open) return;
    const channel=key==='qr'?f.slot:key==='sms'?'2FA':'Cookie';
    toast('登录成功 · 冷却已解除');
    Object.assign(j,{status:'ok',enabled:true,slotTag:channel,summary:'会话已恢复 · '+channel,nextRunAt:nextRun(j.cron),lastRunAt:'今天 '+clock().slice(0,5),lastDurationSec:0.8,screenshot:null});
    j.streak7d[6]='ok';
    record(j,{status:'ok',summary:j.summary,lastRunAt:clock(),lastDurationSec:0.8,logs:[clock()+' [INFO] '+channel+' 验证通过，已恢复调度']});
    refresh();
    setTimeout(()=>d.close(),850);
  },850);
}

// Drafts are independent of the last successfully loaded version.
let editing=plugins[0].id, file='plugin.py', editorSize;
for(const p of plugins) p.draft={...p.files};
function pageHeading(title,actions='',icon=''){
  return `<div class="pageHeading"><h1>${I(icon,26)}${title}</h1>${actions}</div>`;
}
function workbench(){
  const p=plugin(editing);
  return `${pageHeading('插件工作台',button('newPlugin','新建插件','plus','primary'))}
    <div class="workspace panel">
      <aside class="tree"><h3>插件 <span class="muted">${plugins.length}</span></h3>${plugins.map(item=>`<div>${button('plugin',item.id,'folder',p===item?'active':'',item.id)}
      ${p===item?Object.keys(p.files).map(k=>button('file',k,'file','file '+(k===file?'active':''),k)).join(''):''}</div>`).join('')}</aside>
      <div class="editor">
        <div class="row"><h2>${esc(p.name)}</h2>${p.custom?ib('deletePlugin','删除插件','trash',p.id,'red'):''}</div>
        <p class="muted">${esc(p.description)}</p>
        <div class="editorTitle"><code>${esc(file)}</code><span class="version">v${p.version} · 加载于 ${p.updatedAt}</span></div>
        <div class="source"><pre class="numbers" aria-hidden="true"></pre><div class="sourceText"><pre aria-hidden="true" class="paint"></pre><textarea spellcheck="false" aria-label="代码编辑器" wrap="soft" id="code">${esc(p.draft[file])}</textarea></div></div>
        <div class="actions">${button('trial','试运行','play')}${button('reload','语法校验并热重载','refresh','primary')}</div>
        <div class="editorOut" role="status">${I('checkCircle')} 已加载 · ${Object.keys(p.files).length} 个文件</div>
      </div>
    </div>`;
}
function highlight(str){
  const token=/(#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b(?:from|import|def|with|as|if|else|return|True|False|in|not|and|or|class|async|await|None)\b)/g;
  return str.split(token).map((part,i)=>i%2?`<span class="tok${part.startsWith('#')?'Comment':/^["']/.test(part)?'Str':'Key'}">${esc(part)}</span>`:esc(part)).join('');
}
function paintEditor(){
  const el=$('#code'), pre=$('.paint'), lines=$('.numbers');
  const p=plugin(editing);
  const paint=()=>{
    p.draft[file]=el.value;
    pre.innerHTML=el.value.split('\n').map(line=>'<div>'+highlight(line)+'</div>').join('');
    measure();
  };
  function measure(){
    pre.style.width=el.clientWidth+'px';
    lines.innerHTML=[...pre.children].map((row,i)=>'<div style="height:'+row.offsetHeight+'px">'+(i+1)+'</div>').join('');
    sync();
  }
  editorSize=new ResizeObserver(measure);
  editorSize.observe(el);
  function sync(){
    pre.style.transform='translate('+(-el.scrollLeft)+'px,'+(-el.scrollTop)+'px)';
    lines.scrollTop=el.scrollTop;
  }
  el.oninput=()=>{paint();$('.editorOut').textContent='草稿已更新 · 尚未热重载'};
  el.onscroll=sync;
  el.onkeydown=e=>{
    if(e.key==='Tab'&&!e.shiftKey){
      e.preventDefault();
      el.setRangeText('    ',el.selectionStart,el.selectionEnd,'end');
      el.oninput();
    }
    if((e.ctrlKey||e.metaKey)&&e.key==='s'){e.preventDefault();validate(true)}
  };
  paint();
}
function syntaxError(name,source){
  if(name.endsWith('.json')){
    try{JSON.parse(source)}catch(err){
      const position=+(err.message.match(/position (\d+)/)?.[1]||source.length);
      return [source.slice(0,position).split('\n').length,'JSON 格式错误'];
    }
    return;
  }
  const stack=[],rows=source.split('\n');
  for(let i=0;i<rows.length;i++){
    const line=rows[i].replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*/g,'').trim();
    if(/^(?:async\s+)?def\b/.test(line)&&! /^(?:async\s+)?def\s+[\w\u4e00-\u9fff]+\s*\(.*\).*:\s*(.*)$/.test(line)) return [i+1,'函数声明无效，请检查函数名、括号及冒号'];
    if(/['"]/.test(line)) return [i+1,'字符串未闭合'];
    for(const char of line){
      if('([{'.includes(char)) stack.push([char,i+1]);
      if(')]}'.includes(char)&&stack.pop()?.[0]!=='([{'[')]}'.indexOf(char)]) return [i+1,'括号不匹配'];
    }
  }
  if(stack.length) return [stack.at(-1)[1],'括号未闭合'];
  if(name==='plugin.py'&&!/^\s*(?:async\s+)?def\s+run\s*\(/m.test(source)) return [1,'缺少 run 入口函数'];
}
function validate(reload){
  const p=plugin(editing);
  for(const [k,v] of Object.entries(p.draft)){
    const err=syntaxError(k,v);
    if(err){
      if(file!==k){file=k;render()}
      const out=$('.editorOut'), el=$('#code');
      out.textContent=k+' · 第 '+err[0]+' 行 · '+err[1];
      out.className='editorOut red';
      const lines=v.split('\n'), offset=lines.slice(0,err[0]-1).reduce((n,l)=>n+l.length+1,0);
      el.focus();el.setSelectionRange(offset,offset+lines[err[0]-1].length);
      const row=$('.paint').children[err[0]-1];
      if(row) el.scrollTop=Math.max(0,row.offsetTop-66);
      return;
    }
  }
  const out=$('.editorOut');
  out.className='editorOut good';
  if(!reload){
    const msg=p.draft['plugin.py'].match(/TaskResult\.ok\(\s*["']([^"']+)["']/)?.[1];
    out.textContent='['+clock()+'] '+p.id+' · '+p.defaultEngine+' · 试运行成功 · '+(msg||'run(ctx) 返回 OK')+' · 0.38 s';
  }else{
    p.previous=p.files;
    p.files={...p.draft};
    p.version=p.version.replace(/\d+$/,n=>+n+1);
    p.updatedAt=stamp();
    $('.version').textContent='v'+p.version+' · 加载于 '+p.updatedAt;
    out.textContent='语法校验通过，已热重载 '+p.id+' v'+p.version;
  }
}
function newPlugin(){
  modal('新建插件',`<form class="stack" data-form="newPlugin">
    ${field('插件标识',input('id','','placeholder="my_task" required maxlength="40"'))}
    ${field('显示名称',input('name','','required maxlength="45"'))}
    ${field('执行通道',select('engine',{http:'纯 HTTP',chromium:'Chromium',camoufox:'Camoufox'},'http'))}
    ${field('默认 Cron',input('cron','0 8 * * *','required'))}
    ${submit('创建并编辑','plus')}</form>`);
}
function addPlugin(f,d){
  const id=f.id.trim(), name=f.name.trim();
  if(!/^[a-zA-Z_]\w*$/.test(id)||plugin(id)||Object.hasOwn(Object.prototype,id)) return toast('标识需唯一，以字母或下划线开头，仅含字母、数字和下划线');
  if(!name||!nextRun(f.cron)) return toast('请检查名称和默认 Cron');
  const files={'plugin.py':'from orbit_sdk import TaskContext, TaskResult\n\nMETA = {"id": "'+id+'", "name": '+JSON.stringify(name)+'}\n\ndef run(ctx: TaskContext) -> TaskResult:\n    return TaskResult.ok("执行成功")\n'};
  plugins.push({id,name,custom:true,defaultCron:f.cron,defaultEngine:f.engine,needsBrowser:f.engine!=='http',version:'1.0.0',updatedAt:stamp(),description:'自定义插件 · '+f.engine,files,draft:{...files}});
  editing=id;file='plugin.py';d.close();render();
}

function proxyPool(){
  return pageHeading('代理池',button('editProxy','新增代理','plus','primary'))+`<div class="proxyGrid">${proxies.map(p=>`
    <section class="panel padded" data-proxy="${p.id}">
      <div class="row"><h2>${I('globe',19)}${esc(p.name)}</h2>${p.isDefault?'<span class="tag">全局默认</span>':button('default','设为默认','','quiet',p.id)}</div>
      <p class="muted mono">${p.builtin?'DIRECT · 不经过代理':esc(p.url.replace(/\/\/.*@/,'//***@'))}</p>
      <div class="proxyResult">${proxyResult(p)}</div>
      <div class="actions">${button('testProxy','测速与出口 IP','activity','',p.id,p.testing?'disabled':'')}
      ${!p.builtin?button('editProxy','编辑','sliders','',p.id)+ib('deleteProxy','删除代理','trash',p.id,'red'):''}</div>
    </section>`).join('')}</div>`;
}
function proxyResult(p){
  return p.testing?'正在检测出口…':p.lastExitIp?`<b class="mono">${p.lastLatencyMs} ms</b> ${p.lastExitIp} · ${p.lastLocation}<small>上次检测 · ${p.lastChecked}</small>`:'尚未测速';
}
function editProxy(p){
  modal(p?'编辑代理':'新增代理',`<form class="stack" data-form="proxy">
    ${input('id',p?.id,'type="hidden"')}
    ${field('名称',input('name',p?.name,'required maxlength="35"'))}
    ${field('地址 · HTTP / SOCKS5',input('url',p?.url,'required placeholder="socks5://127.0.0.1:1080"'))}
    ${submit('保存代理')}</form>`);
}
function saveProxy(f,d){
  const name=f.name.trim(), url=f.url.trim();
  if(!name||proxies.some(p=>p.name===name&&p.id!==f.id)) return toast('请填写唯一的代理名称');
  let parsed;
  try{parsed=new URL(url)}catch{}
  if(!parsed?.hostname||!/^((https?)|socks5):\/\//i.test(url)) return toast('请输入有效的 HTTP 或 SOCKS5 地址');
  const p=proxy(f.id)||{id:'custom-'+(++seq)};
  if(p.url!==url) p.lastExitIp=null;
  Object.assign(p,{name,url,protocol:parsed.protocol.slice(0,-1)});
  if(!f.id) proxies.push(p);
  d.close();render();toast('代理已保存');
}
function testProxy(p){
  if(p.testing) return;
  p.testing=true;
  function update(){
    const card=$('[data-proxy="'+p.id+'"]');
    if(card){
      $('.proxyResult',card).innerHTML=proxyResult(p);
      $('[data-act=testProxy]',card).disabled=p.testing;
    }
    if(page==='home'&&!locked) skin.proxyTest?.(p);
  }
  update();
  setTimeout(()=>{
    p.testing=false;
    p.lastLatencyMs=15+Math.floor(Math.random()*90);
    p.lastExitIp||='203.0.113.'+(10+proxies.indexOf(p));
    p.lastLocation||='新加坡';
    p.lastChecked=clock();
    update();
  },750);
}
function notifyForm(){
  const {telegram:t,webhook:w,dailyDigest:m}=notifications;
  return pageHeading('通知中心')+`<form class="notifyGrid" data-form="notify">
    <section class="panel padded stack"><h2>${I('send',20)}Telegram Bot</h2>
      ${check('tg','启用 Telegram',t.enabled)}
      ${field('Bot Token',input('token','','type="password" placeholder="'+esc(t.botMasked)+'" autocomplete="off"'))}
      ${field('Chat ID',input('chat',t.chatId))}
      ${check('attach','附带失败截图',t.attachScreenshot)}
      ${button('testNotify','发送测试消息','send')}<output role="status"></output>
    </section>
    <section class="panel padded stack"><h2>${I('globe',20)}Webhook</h2>
      ${check('hook','启用 Webhook',w.enabled)}
      ${field('接收地址',input('url',w.url,'type="url" placeholder="https://example.com/hook"'))}
      ${field('请求方式',select('method',{POST:'POST',PUT:'PUT'},w.method))}</section>
    <section class="panel padded stack"><h2>${I('sun',20)}每日合并晨报</h2>
      ${check('digest','每天发送汇总',m.enabled)}
      ${field('发送时间 · 北京时间',input('time',m.time,'type="time" required'))}
      ${check('only','仅在有异常时发送',m.onlyWhenIssues)}</section>
    <div class="actions">${submit('保存通知设置')}</div></form>`;
}
function saveNotifications(f){
  if(f.tg&&!f.chat.trim()) return toast('请填写 Chat ID');
  if(f.hook&&!/^https?:\/\//i.test(f.url)) return toast('请填写 Webhook 接收地址');
  notifications.telegram={enabled:!!f.tg,botMasked:f.token?'••••••••':notifications.telegram.botMasked,chatId:f.chat,attachScreenshot:!!f.attach};
  notifications.webhook={enabled:!!f.hook,url:f.url,method:f.method};
  notifications.dailyDigest={enabled:!!f.digest,time:f.time,onlyWhenIssues:!!f.only};
  render();toast('通知设置已保存');
}
function security(){
  return pageHeading('通行密钥')+`<section class="panel keys">${passkeys.map(k=>`<div class="keyrow">${I('key',23)}<div><h3>${esc(k.label)}</h3>
    <small>${esc(k.device)} · 最近使用 ${k.lastUsedAt}</small><small>绑定于 ${k.createdAt}</small></div>
    ${button('unbind','解绑','','red',k.id)}</div>`).join('')||'<p class="padded">尚未绑定设备</p>'}</section>
    <section class="panel padded stack bind"><h2>${I('terminal',21)}绑定新设备</h2>
    <div>${button('generate','生成 CLI 一次性绑定指令','key','primary')}</div><div id="command"></div></section>`;
}
async function copyCommand(){
  const el=$('#command textarea');
  try{await navigator.clipboard.writeText(el.value)}
  catch{
    el.select();
    if(!document.execCommand('copy')) return toast('指令已选中，请按 Ctrl + C 复制');
  }
  toast('指令已复制');
}
const actions={
  nav:id=>{if(id!==page) goto(id)},
  lock:()=>transition(()=>{locked=true;render()}),unlock,
  close:(id,b,d)=>d.close(),
  clear:()=>{Object.assign(search,{q:'',status:'',group:''});render()},
  createJob:createInstance, toggle:id=>setEnabled(job(id)),run:id=>run(job(id)),
  detail:id=>detail(job(id)),removeJob:(id,b,d)=>removeInstance(job(id),d),
  shot:(id,b,d)=>lightbox(id?job(id).screenshot:d.entry.screenshot),
  rescue:id=>openRescue(job(id)),authTab:(id,b,d)=>authTab(d,id),
  plugin:id=>{editing=id;file='plugin.py';render()},
  file:id=>{file=id;render()},newPlugin,
  deletePlugin:id=>{
    if(jobs.some(j=>j.pluginId===id)) return toast('请先删除使用该插件的实例');
    confirmAction('删除插件','删除「'+plugin(id).name+'」及其全部文件？',()=>{
      plugins.splice(plugins.indexOf(plugin(id)),1);editing=plugins[0].id;file='plugin.py';render();toast('插件已删除');
    });
  },
  reload:()=>validate(true),trial:()=>validate(false),
  editProxy:id=>editProxy(proxy(id)),
  testProxy:id=>testProxy(proxy(id)),
  default:id=>{proxies.forEach(p=>p.isDefault=p.id===id);render();toast('已更新全局默认代理')},
  deleteProxy:id=>confirmAction('删除代理','确认删除「'+proxy(id).name+'」？使用它的实例将切换为直连。',()=>{
    if(proxy(id).isDefault) proxy('direct').isDefault=true;
    proxies.splice(proxies.indexOf(proxy(id)),1);
    jobs.forEach(j=>{if(j.proxyId===id) j.proxyId='direct'});
    render();toast('代理已删除');
  }),
  testNotify:(id,b)=>{
    const form=b.form, out=$('output',form);
    if(!form.elements.chat.value.trim()) return out.textContent='请填写 Chat ID';
    b.disabled=true;out.textContent='正在测试…';
    setTimeout(()=>{b.disabled=false;out.textContent='测试通过 · Chat ID '+form.elements.chat.value},600);
  },
  unbind:id=>confirmAction('解绑通行密钥','确认解绑「'+passkeys.find(k=>k.id===id).label+'」？',()=>{
    passkeys.splice(passkeys.findIndex(k=>k.id===id),1);render();toast('设备已解绑');
  },'确认解绑'),
  generate:()=>$('#command').innerHTML='<textarea readonly name="bind" aria-label="绑定指令" rows="2">orbit passkey bind --once '+crypto.randomUUID()+'</textarea>'+button('copy','复制','copy'),
  copy:copyCommand
};
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-act]');
  if(!b||b.disabled) return;
  const handle=actions[b.dataset.act] || skin.actions?.[b.dataset.act];
  handle?.(b.dataset.id,b,b.closest('dialog'));
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  const form=e.target, f=Object.fromEntries(new FormData(form)), d=form.closest('dialog');
  switch(form.dataset.form){
    case 'recover': if(f.recovery.trim()) unlock(); break;
    case 'createJob':case 'updateJob':saveJob(form,f,d);break;
    case 'rescue':restore(d,f);break;
    case 'newPlugin':addPlugin(f,d);break;
    case 'proxy':saveProxy(f,d);break;
    case 'notify':saveNotifications(f);break;
    case 'command':skin.command(f.command);break;
  }
});
document.addEventListener('input',e=>{
  if(e.target.name==='search'){search.q=e.target.value;skin.refresh()}
});
document.addEventListener('change',e=>{
  const el=e.target,d=el.closest('dialog');
  switch(el.name){
    case 'status':case 'group':search[el.name]=el.value;skin.refresh();break;
    case 'pluginId':el.form.elements.cron.value=plugin(el.value).defaultCron;break;
    case 'history':d.entry=job(d.dataset.id).history[+el.value];drawLogs(d);break;
    default:skin.change?.(el);
  }
});
