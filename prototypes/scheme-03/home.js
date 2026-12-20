'use strict';
let comparison='nodeseek';
const days=Array.from({length:7},(_,i)=>dateAgo(6-i));
function stats(){
  return ['ok','running','queued','need_action','failed','disabled','idle'].filter(s=>count(s)).map(s=>`<span class="badge ${s}"><i class="dot"></i>${states[s]} <b>${count(s)}</b></span>`).join('');
}
function matrixRow(j){
  const week=j.streak7d.slice();
  week[6]=state(j);
  const cells=week.map((s,i)=>`<i class="cell ${s}" data-day="${days[i].slice(8)}" title="${days[i]} · ${states[s]}" aria-label="${days[i]} ${states[s]}"></i>`).join('');
  const rate=Math.round(100*week.filter(s=>s==='ok').length/7);
  return `<article class="gridrow" data-job="${j.id}">
    <button class="name" data-act="detail" data-id="${j.id}" title="查看详情 · ${esc(j.summary)}"><span class="glyph">${I(glyph(j.pluginId),17)}</span><span>${esc(j.name)}<small class="mono">${esc(j.pluginId)}</small></span></button>
    <div class="status">${statusOf(j)}<small class="mono">${duration(j)}</small></div>
    <div class="week">${cells}<b>${rate}%</b></div>
    <div class="engine">${I(j.needsBrowser?'globe':'zap',14)}${j.needsBrowser?'浏览器':'HTTP'}</div>
    <div class="schedule"><code>${esc(j.cron)}</code><small>${nextLabel(j)}</small></div>
    <div class="route">${esc(proxy(j.proxyId).name)}<small title="${policies[j.notifyPolicy]}">${notes[j.notifyPolicy]}</small></div>
    <div class="controls">${toggle(j)}${play(j)}${rescue(j)}</div>
  </article>`;
}
function renderDiff(){
  const p=plugin(comparison)||plugins[0];
  const keys=Object.keys(p.files);
  const draft=keys.some(k=>p.draft[k]!==p.files[k]);
  const before=draft?p.files:p.previous||p.files, after=draft?p.draft:p.files;
  const changed=keys.filter(k=>before[k]!==after[k]);
  const label=draft?'草稿与已加载版本':changed.length?'与上一版本对比':'与已加载版本一致';
  $('#compare').innerHTML=(changed.length?changed:['plugin.py']).map(k=>{
    const lines=after[k].split('\n'), prev=before[k].split('\n');
    let first=0, tail=0;
    while(first<lines.length && lines[first]===prev[first]) first++;
    while(tail<Math.min(prev.length,lines.length)-first && prev.at(-1-tail)===lines.at(-1-tail)) tail++;
    const context=(start,end)=>lines.slice(start,end).map((line,i)=>`<div><em>${start+i+1}</em>${highlight(line)}</div>`).join('');
    const diff=(rows,cls,symbol)=>rows.slice(first,rows.length-tail).map(line=>`<div class="${cls}"><em>${symbol}</em>${esc(line)}</div>`).join('');
    const body=changed.length?context(Math.max(0,first-2),first)+diff(prev,'minus','−')+diff(lines,'plus','+')+
      context(lines.length-tail,lines.length-tail+2):context(Math.max(0,lines.findIndex(l=>l.startsWith('def run'))));
    return `<div class="comparison"><span>${esc(k)} · v${p.version}</span><span>${label}</span></div>${body}`;
  }).join('');
}
const skin={
  title:'任务矩阵',nav:'任务总览',icon:'layers',
  tools:()=>`<time class="live"></time>${ib('theme',themeDark?'切换浅色':'切换深色',themeDark?'sun':'moon')}`,
  home:()=>`
    <div class="mast"><div class="title"><h1>任务矩阵</h1><span class="total mono"></span><div id="stats"></div></div>${createJob()}</div>
    <div class="bar"><div class="queue"></div>${filters()}</div>
    <section class="panel matrix">
      <div class="gridrow labels"><span>任务实例 / 插件</span><span>状态 / 耗时</span>
      <div class="week">${days.map(d=>`<span>${d.slice(8)}</span>`).join('')}<b>连签率</b></div>
      <span>通道</span><span>Cron / 下次执行</span><span>代理 / 通知</span><span>操作</span></div>
      <div id="rows"></div>
      <footer><span class="range">${days[0].replaceAll('-','.')} — ${days[6].slice(5).replace('-','.')}</span>
        <div class="legend">${[['ok','成功'],['running','执行中'],['queued','排队'],['need_action','需介入'],['failed','失败'],['disabled','停用']].map(([s,t])=>`<span><i class="cell ${s}"></i>${t}</span>`).join('')}</div>
      </footer>
    </section>
    <section class="split">
      <article class="panel"><div class="row"><h3>${I('terminal',18)} 实时日志</h3><span class="mono liveflag"><i class="dot"></i> LIVE</span></div><div id="events"></div></article>
      <article class="panel"><div class="row"><h3>${I('code',18)} 代码对比</h3><select aria-label="选择对比插件" name="compare">${opt(Object.fromEntries(plugins.map(p=>[p.id,p.id])),comparison)}</select></div><div id="compare"></div></article>
    </section>`,
  queue:()=>queueText(),
  refresh(){
    const list=visibleJobs();
    $('#rows').innerHTML=list.map(matrixRow).join('')||noJobs();
    $('.total').textContent=list.length;
    $('#stats').innerHTML=stats();
    this.stream();if(!$('#compare').childElementCount) renderDiff();
  },
  stream(){
    const entries=flow.flatMap(({j,entry})=>entry.logs.map(line=>({j,line}))).reverse();
    entries.sort((a,b)=> (b.line.startsWith('昨天')?'':b.line.slice(0,8)).localeCompare(a.line.startsWith('昨天')?'':a.line.slice(0,8)));
    $('#events').innerHTML=entries.slice(0,20).map(({j,line})=>logLine(line.replace('] ','] '+j.pluginId+' · '))).join('')||'<p>暂无记录</p>';
  },
  change(el){if(el.name==='compare'){comparison=el.value;renderDiff()}},
  actions:{
    theme(){
      themeDark=!themeDark;
      document.documentElement.classList.toggle('dark',themeDark);
      $('.utilities').innerHTML=skin.tools()+ib('lock','锁定','lock');tick();
    }
  }
};
document.addEventListener('click',e=>{
  const row=e.target.closest('.gridrow[data-job]');
  if(row&&!e.target.closest('button')) detail(job(row.dataset.job));
});
init();
