'use strict';
// A self-contained landscape. The tree groups and field contours scale with the cover.
function landscape(){
  const trees=[[404,152,.44],[428,139,.7],[540,143,.7],[565,149,1.05],[589,166,.65],[618,163,1.3],[370,192,.68],[351,200,.4],[315,205,.53],[525,211,.86],[565,211,.63],[605,224,1.2]];
  const furrows=Array.from({length:12},(_,i)=>`<path d="M${390+i*14} 251 Q${465+i*9} ${172+i*3} 662 ${155+i*6}"/>`).join('');
  return `<svg class="landscape" viewBox="0 0 640 252" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x2=".85" y2=".65"><stop stop-color="#fcf9ed"/><stop offset=".67" stop-color="#f9efda"/><stop offset="1" stop-color="#f9d8af"/></linearGradient>
      <linearGradient id="sun" x2="0" y2="1"><stop stop-color="#f59658"/><stop offset="1" stop-color="#f9bc72"/></linearGradient>
      <filter id="paper"><feTurbulence type="fractalNoise" baseFrequency=".66" numOctaves="3" stitchTiles="stitch"/></filter>
      <g id="fir"><path fill="#244f43" d="M0 0v-38l-12 23 6-1-12 11 17-2v7z"/><path fill="#346754" d="M0 0v-38l10 20-4 1 10 12-15-2v7z"/></g>
      <g id="cypress"><path fill="#835b44" d="M-1 0h2v-26h-2z"/><path fill="#345e49" d="M0-60C-8-58-17-8 0-8S8-58 0-60Z"/><path fill="#204c40" d="M0-8Q18-8 0-60Z"/></g>
    </defs>
    <rect width="640" height="252" fill="url(#sky)"/>
    <circle cx="497" cy="79" r="61" fill="#ffe6bc"/><circle cx="497" cy="79" r="45" fill="url(#sun)"/>
    <g fill="#fffcf2" opacity=".93">
      <path d="M330 73q9-8 26-7 11-22 32-8 16-1 21 11l42 4Z"/>
      <path d="M521 45l33-4q6-11 22-9 19-24 35 2 15-3 23 11Z"/>
      <path d="M440 91l95-3 27 3Z"/>
    </g>
    <g stroke="#876345" fill="none" stroke-linecap="round" stroke-width="2">
      <path d="M404 40q6-2 10 3 4-7 10-7M426 49q5-1 7 2 4-5 8-5M387 33q4-1 7 3 3-5 6-5"/>
    </g>
    <path fill="#e5c5a1" d="M234 159Q339 116 394 109T510 106Q603 67 640 73V252H234Z"/>
    <path fill="#a8b798" d="M221 180Q292 170 383 123T552 117Q613 92 640 99V252H221Z"/>
    <path fill="#769883" d="M285 186Q421 119 497 129T640 101V252H285Z"/>
    <path fill="#507d67" d="M310 178Q452 107 640 136V252H310Z"/>
    <path fill="#b7bf88" d="M53 252C194 206 356 120 493 135S580 146 640 143V252Z"/>
    <g transform="translate(448 101)">
      <path fill="#fdf1d7" d="M0 16 16 0l17 16v19H0Z"/><path fill="#efd4ad" d="M33 16h38v19H33Z"/>
      <path fill="#bd5935" d="M16 0h40l19 18H32Z"/><path stroke="#8f4531" stroke-width="3" fill="none" d="M-3 18 16 0l18 18"/>
      <path fill="#9a5037" d="M47-4h6v11h-6Z"/><path fill="#554b37" d="M11 35V22a4 4 0 0 1 8 0v13ZM42 22h6v8h-6Zm14 0h6v8h-6Z"/>
      <path stroke="#fff7ea" stroke-width="3" stroke-linecap="round" fill="none" d="M50-9c4-7-13-7-10-14"/>
    </g>
    <path fill="#819e66" d="M120 252Q400 121 570 136L640 140V252Z"/>
    <path fill="#f8deb0" d="M458 135Q522 140 458 146C386 155 483 159 455 173Q442 181 399 194L369 192Q403 182 428 174C480 159 374 153 454 144Q513 139 458 135"/>
    <path fill="#467658" d="M0 252Q107 246 217 207T418 182Q508 199 640 181V252Z"/>
    <path fill="#df9b59" d="M315 252Q422 171 640 146V252Z"/>
    <g fill="none" stroke="#efbe7b" stroke-width="2.6">${furrows}</g>
    <path fill="#285747" d="M0 239Q118 248 203 221C322 186 382 186 519 252H0Z"/>
    <path fill="#214a3a" d="M359 252Q496 203 640 190V252Z"/>
    ${trees.map(([x,y,s],i)=>`<use href="#${i%3===1?'cypress':'fir'}" transform="translate(${x} ${y}) scale(${s})"/>`).join('')}
    <rect filter="url(#paper)" opacity=".115" width="640" height="252"/>
  </svg>`;
}
const palette={nodeseek:'lilac',dian115:'ochre',hhpt:'aqua',nexusphp_pt:'blue',tieba:'blue',ehentai:'rose'};
const briefs={
  'job-115-anniv':'好运天天见第 8 期报名成功，老乡星期五进度 2/3',
  'job-115-alt':'触发异地验证，已暂停执行。请扫码恢复会话。',
  'job-nodeseek':'Turnstile 验证超时，建议切换香港住宅代理。',
  'job-dian115-main':'今日签到 +15 积分，累计 2,480 分',
  'job-agsvpt':'已连续签到 118 天，魔力值 94,320.5',
  'job-ehentai':'今日活跃奖励 +10 EXP / +450 Credits',
  'job-tieba':'上次签到 28 / 28 个贴吧，已手动暂停'
};
function report(){
  const issues=jobs.filter(j=>['need_action','failed'].includes(state(j)));
  const enabled=jobs.filter(j=>j.enabled).length;
  const date=now();
  return `<section class="cover panel">${landscape()}<div class="coverText">
      <span class="date">${date.getUTCMonth()+1} 月 ${date.getUTCDate()} 日　星期${'日一二三四五六'[date.getUTCDay()]}</span>
      <h1>今日晨报</h1>
      <div class="score"><strong>${count('ok')}</strong> / ${enabled} <span>已完成</span></div>
      <p>${issues.length?'还有 '+issues.length+' 项任务需要处理':enabled===count('ok')?'今天的任务都已完成':'所有任务运行正常'}</p>
    </div></section>
    <section class="panel issues"><h2><span class="symbol">${I('bell',19)}</span>待处理 <em>${issues.length}</em></h2>
      ${issues.map(j=>`<button data-act="locate" data-id="${j.id}"><div>${esc(j.name)}<small>${state(j)==='failed'?'验证超时 · 执行失败':'会话失效 · 需要扫码'}</small></div>${I('chevronRight',17)}</button>`).join('')||'<div class="empty">暂时没有异常</div>'}
    </section>
    <section class="panel queue"></section>`;
}
function jobCard(j){
  const r=j.live;
  const summary=r?.summary || (j.history.length<=7&&briefs[j.id])||j.summary;
  return `<article class="card panel ${state(j)}" data-job="${j.id}">
    <div class="cardTop">
      <button class="open" data-act="detail" data-id="${j.id}">
        <span class="tile ${palette[j.pluginId]||''}">${I(glyph(j.pluginId),23)}</span>
        <span class="jobName">${esc(j.name)}<small>${esc(j.pluginId)} · ${j.needsBrowser?'浏览器':'HTTP'}</small></span>
      </button>${toggle(j)}
    </div>
    <div class="signal">${statusOf(j)}<small>${r?'本次 '+r.lastRunAt:j.lastRunAt}　${r?'':duration(j)}</small>
      ${j.screenshot&&state(j)==='failed'?button('shot','截图','image','quiet',j.id):''}</div>
    <p title="${esc(r?.summary||j.summary)}">${esc(summary)}</p>
    <div class="schedule">${I('clock',15)} 下次　${nextLabel(j)} <code>${esc(j.cron)}</code></div>
    <div class="cardFoot">
      <label title="出口代理">${I('globe',15)}<span>${esc(proxy(j.proxyId).name)}</span><select aria-label="出口代理" name="quickProxy" data-id="${j.id}">${opt(listMap(proxies),j.proxyId)}</select></label>
      <label title="${policies[j.notifyPolicy]}">${I(j.notifyPolicy==='silent'?'bellOff':'bell',15)}<span>${notes[j.notifyPolicy]}</span><select aria-label="通知策略" name="quickNotify" data-id="${j.id}">${opt(policies,j.notifyPolicy)}</select></label>
      ${rescue(j)}${play(j)}
    </div>
  </article>`;
}
const skin={
  title:'今日晨报',nav:'我的任务',icon:'layers',
  tools:()=>`<time class="live"></time>`,
  home:()=>`<div class="overview"></div>
    <div class="jobBar"><h2>我的任务 <em id="total"></em></h2>${filters()}${createJob()}</div>
    <div class="cardGrid"></div>`,
  queue(){
    return `<h2>浏览器槽位</h2>
      <div class="gauge ${active?'busy':''}"><div><b>${active?1:0}</b> / 1</div></div>
      <strong>${active?esc(active.name):'当前空闲'}</strong><small>${queue.length?queue.length+' 个排队 · '+queue.map(j=>esc(j.name)).join(' → '):'暂无排队任务'}</small>`;
  },
  refresh(){
    const list=visibleJobs();
    $('.overview').innerHTML=report();
    $('.queue').innerHTML=this.queue();
    $('#total').textContent=list.length;
    $('.cardGrid').innerHTML=list.map(jobCard).join('')||noJobs();
  },
  change(el){
    if(!['quickProxy','quickNotify'].includes(el.name)) return;
    const j=job(el.dataset.id);
    j[el.name==='quickProxy'?'proxyId':'notifyPolicy']=el.value;
    this.refresh();toast(el.name==='quickProxy'?'出口代理已更新':'通知策略已更新');
  },
  actions:{
    locate(id){
      if(!visibleJobs().includes(job(id))){
        Object.assign(search,{q:'',status:'',group:''});render();
      }
      const el=$('[data-job="'+id+'"]');
      el.scrollIntoView({block:'center',behavior:reduce.matches?'instant':'smooth'});
      $('.open',el).focus({preventScroll:true});
      el.classList.add('located');setTimeout(()=>el.classList.remove('located'),1800);
    }
  }
};
document.addEventListener('click',e=>{
  const c=e.target.closest('article.card');
  if(c&&!e.target.closest('button, label, select')) detail(job(c.dataset.job));
});
init();
