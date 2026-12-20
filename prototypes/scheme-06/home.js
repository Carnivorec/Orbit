'use strict';
let selected=job(meta.browserQueue.activeJobId), follow=true, historyIndex=0;
const commands=[], feedbackBlocks=[];
const idx=j=>jobs.indexOf(j)+1;
function choose(j){
  selected=j;follow=false;
  if(!$('#rail')) return;
  if(!visibleJobs().includes(j)){
    Object.assign(search,{q:'',status:'',group:''});
    $('.filters input').value='';
    $$('.filters select').forEach(el=>el.value='');
  }
  skin.refresh();
}
function rail(){
  const list=visibleJobs();
  return list.map(j=>`<button class="instance ${selected===j?'picked':''}" data-act="pick" data-id="${j.id}" data-job="${j.id}">
    <span class="num">[${idx(j)}]</span>
    <span class="itemName">${esc(j.name)}</span>${statusOf(j)}
    <small>${I(j.needsBrowser?'globe':'zap',12)} ${esc(j.pluginId)} · ${duration(j)}</small></button>`).join('')||noJobs();
}
function selectedJob(j){
  if(!j) return '<div class="empty">请选择实例</div>';
  return `<section class="selected"><div class="row">
    <div class="target"><span class="num">[${idx(j)}]</span><h2>${esc(j.name)}</h2>${toggle(j)}</div>
    <div class="controls">${play(j,true)}${rescue(j)}${ib('detail','实例详情与设置','sliders',j.id)}</div></div>
    <div class="facts">
      <span>${I('clock',14)}<code>${esc(j.cron)}</code> → ${nextLabel(j)}</span>
      <span>${I('globe',14)}${esc(proxy(j.proxyId).name)}</span>
      <span>${I('bell',14)}${policies[j.notifyPolicy]}</span>
      <span>${I('layers',14)}${esc(j.engine)}</span>
    </div></section>`;
}
function block({j,entry:r},focused){
  const failed=r.status==='failed'||r.status==='need_action';
  const expanded=r.expanded ?? (focused||failed||r.status==='running'||r.logs.length<=2);
  const lines=expanded?r.logs:[];
  const position=flow.findIndex(item=>item.entry===r);
  const shot=r.screenshot?button('blockShot','现场截图','image','tiny',position):'';
  return `<article class="block ${r.status} ${focused?'focus':''}">
    <button class="prompt" data-act="expand" data-id="${position}" aria-expanded="${expanded}" title="${expanded?'收起日志':'展开全部 '+r.logs.length+' 行日志'}"><span class="exec"><b>❯</b> run <strong>${esc(j.pluginId)}</strong> <span>--id ${idx(j)}</span></span>
      ${badge(r.status)}<time>${esc(r.lastRunAt)}</time>${I('chevronRight',14)}</button>
    ${lines.length?`<div class="lines">${lines.map(logLine).join('')}</div>`:''}
    <div class="blockEnd"><span>${esc(r.summary)}</span><div>${shot}<code>${duration(r)}</code></div></div>
  </article>`;
}
function stream(){
  const box=$('#flow');
  if(!box) return;
  const y=box.scrollTop;
  const ordered=flow.slice();
  const pos=ordered.findIndex(r=>r.j===selected);
  if(pos>0) ordered.unshift(...ordered.splice(pos,1));
  box.innerHTML=feedbackBlocks.map(item=>`<article class="block system"><div class="prompt"><span class="exec"><b>❯</b> ${esc(item.cmd)}</span><time>${item.time}</time></div><div class="lines">${item.body}</div></article>`).join('')+
    ordered.map((item,i)=>block(item,i===0)).join('')||'<div class="empty">等待命令</div>';
  box.scrollTop=y;
}
function signal(cmd,body){
  feedbackBlocks.unshift({cmd,body,time:clock()});
  feedbackBlocks.length=Math.min(4,feedbackBlocks.length);
  stream();$('#flow').scrollTop=0;
}
function matchJob(key='',qr=false){
  if(!key) return selected;
  const options=jobs.filter(j=>j.name.toLowerCase().includes(key)||j.pluginId.toLowerCase().includes(key)||j.id===key);
  return jobs[Number(key)-1] || (qr&&options.find(j=>state(j)==='need_action')) || jobs.find(j=>j.pluginId===key||j.id===key) || options[0];
}
function command(raw){
  const value=raw.trim();
  if(!value) return;
  commands.push(value);historyIndex=commands.length;
  $('[name=command]').value='';
  const [cmd,...rest]=value.toLowerCase().split(/\s+/), key=rest.join(' ');
  const j=matchJob(key,cmd==='qr');
  if(cmd==='help') return signal('help','run / qr / info / toggle / edit + 编号、名称或插件标识<br>proxy test · 测试全部出口　 clear · 清除命令反馈');
  if(cmd==='clear'){feedbackBlocks.length=0;stream();return}
  if(value.toLowerCase()==='proxy test'){
    proxies.forEach(testProxy);skin.proxyTest();return;
  }
  if(!['run','qr','info','toggle','edit'].includes(cmd)) return signal(value,'未识别命令，输入 help 查看可用指令');
  if(cmd==='edit'){
    const p=plugin(key)||plugin(j?.pluginId);
    if(!p) return signal(value,'未找到插件');
    editing=p.id;file='plugin.py';goto('code');return;
  }
  if(!j) return signal(value,'未找到实例，请检查编号或名称');
  feedbackBlocks.length=0;
  choose(j);
  $('#flow').scrollTop=0;
  if(cmd==='qr') openRescue(j);
  if(cmd==='info') detail(j);
  if(cmd==='toggle') setEnabled(j);
  if(cmd==='run') run(j);
}
const cpuTrend=[12,9,20,14,24,30,12,17,8,12,21,17,33,25,11,14,19,27,23,20,13,16,14,12];
const skin={
  title:'控制台',nav:'控制台',icon:'terminal',
  tools:()=>`<span class="session"><i class="dot"></i> 已连接</span><time class="live"></time>`,
  home:()=>`<div class="telemetry"><div class="queue"></div><div class="cpu"></div><div class="mem"></div></div>
  <div class="console">
    <aside class="rail">
      <div class="railHead"><h3>${I('layers',17)} 实例 <span id="total"></span></h3>${createJob()}</div>
      ${filters()}
      <div id="rail"></div>
    </aside>
    <section class="desk">
      <div class="flowHead"><h3>${I('activity',19)} 执行流</h3><span id="summary"></span>${button('follow',follow?'跟随执行':'固定实例','activity','quiet')}</div>
      <div id="target"></div>
      <div id="flow"></div>
      <div class="launcher">
        <div class="chips">${['run nodeseek','qr 115','edit','proxy test','help'].map(cmd=>button('shortcut',cmd,'','',cmd)).join('')}</div>
        <form data-form="command"><span class="ps">orbit <b>❯</b></span><input name="command" autocomplete="off" spellcheck="false" placeholder="输入指令，按 Enter 执行" aria-label="命令">
        <button type="submit" aria-label="执行命令">${I('send',16)}</button></form>
      </div>
    </section>
  </div>`,
  queue:()=>`<span class="slot">${I('globe',16)} 浏览器 <b>${active?1:0}/1</b> <strong>${active?esc(active.name):'空闲'}</strong></span>
    <span class="pending" title="${esc(queue.map(j=>j.name).join(' → '))}">排队 <b>${queue.length}</b></span>`,
  tick(){
    if(!$('.cpu')) return;
    const mem=meta.hostMemory;
    const cpu=Math.round(Math.random()*13)+(active?19:6);
    cpuTrend.push(cpu);cpuTrend.shift();
    $('.cpu').innerHTML=`${I('cpu')} CPU <b>${cpu}%</b><span class="graph">${cpuTrend.map(v=>`<i style="height:${v*2.5}%"></i>`).join('')}</span>`;
    const used=mem.usedMb+(active?Math.round(Math.random()*15):-240);
    $('.mem').innerHTML=`RAM <b>${(used/1024).toFixed(2)} / ${(mem.totalMb/1024).toFixed(2)} GB</b><meter min="0" max="${mem.totalMb}" value="${used}"></meter>`;
  },
  refresh(){
    if(!jobs.includes(selected)) selected=jobs[0];
    const list=visibleJobs();
    if(list.length&&!list.includes(selected)){
      selected=list[0];follow=false;
    }
    if(follow&&active&&selected!==active&&list.includes(active)){
      selected=active;$('#flow').scrollTop=0;
    }
    $('#rail').innerHTML=rail();
    $('#total').textContent=visibleJobs().length;
    $('#summary').innerHTML=`<span>${count('running')} 运行中</span><span>${count('failed')+count('need_action')} 需处理</span>`;
    $('#target').innerHTML=selectedJob(selected);
    $('[data-act=follow]').innerHTML=I(follow?'activity':'lock',14)+(follow?'跟随执行':'固定实例');
    $('[data-act=follow]').classList.toggle('tracking',follow);
    stream();
  },
  select:choose,command,stream,
  proxyTest(){
    const i=feedbackBlocks.findIndex(item=>item.cmd==='proxy test');
    if(i>=0) feedbackBlocks.splice(i,1);
    signal('proxy test',proxies.map(p=>`<div>${esc(p.name)} · ${p.testing?'测速中…':p.lastLatencyMs+' ms · '+p.lastExitIp+' · '+p.lastLocation}</div>`).join(''));
  },
  actions:{
    pick(id){
      feedbackBlocks.length=0;choose(job(id));$('#flow').scrollTop=0;
      if(innerWidth<=780) $('.desk').scrollIntoView({block:'start',behavior:reduce.matches?'instant':'smooth'});
    },
    expand(id,b){
      const entry=flow[+id].entry;
      entry.expanded=b.getAttribute('aria-expanded')!=='true';
      stream();
    },
    shortcut:command,
    follow(){
      follow=!follow;
      if(follow){
        Object.assign(search,{q:'',status:'',group:''});
        render();
      }else skin.refresh();
    },
    blockShot:id=>lightbox(flow[Number(id)].entry.screenshot)
  }
};
document.addEventListener('keydown',e=>{
  if(locked||page!=='home'||$('dialog[open]')||e.metaKey||e.altKey||e.ctrlKey) return;
  const input=$('[name=command]');
  if(e.target===input && ['ArrowDown','ArrowUp'].includes(e.key)){
    e.preventDefault();historyIndex=Math.min(commands.length,Math.max(0,historyIndex+(e.key==='ArrowUp'?-1:1)));
    input.value=commands[historyIndex]||'';return;
  }
  if(e.target.matches('input,select,textarea')) return;
  if(e.key==='/'){e.preventDefault();input.focus()}
  if(/^[1-9]$/.test(e.key)&&jobs[+e.key-1]){
    skin.actions.pick(jobs[+e.key-1].id);
    $('.picked')?.scrollIntoView({block:'nearest'});
  }
});
init();
