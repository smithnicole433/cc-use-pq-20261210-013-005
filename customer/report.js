import { box,button,field,form,link,make,minute,panel,stateText,stats,table } from './ui.js';
import { get,qs } from './http-client.js';

function numbers(data) {
  const manifest=[
    ['全部咨询','total'],['直接或后续入队','everQueued'],['当前等候','waiting'],
    ['公告暂缓','deferred'],['正在受理','inService'],['自助办结','selfClosed'],['离开队列','left'],
    ['已人工领取','attended'],['首次等待 P90（分钟）','p90'],['最长仍等待（分钟）','longestOpen'],
  ];
  return stats(manifest.map(([label,id]) => [label,data.summary[id]]));
}
function laneTable(data) {
  return table('各技能队列',['队列','当前等待','暂缓','已领取','已办结','已离队','等待号'],
    data.boards.map(row => [row.name,row.waiting,row.deferred,row.attended,row.resolved,row.left,
      row.queued.join('、')]));
}
function noticeTable(data) {
  if (!data.notices.length) return stateText('本班尚未刊发设施公告。');
  return table('设施公告与原号',['编号','设施','正文','刊发','状态','受影响等待','暂缓原号'],
    data.notices.map(row => [row.id,row.facilityName,row.body,minute(row.published),
      row.active ? '生效中' : (row.withdrawn === null ? '已撤回' : '第 '+row.withdrawn+' 分钟撤回'),
      row.queued,row.ids.join('、') || '—']));
}
function seek() {
  const go=button('核对服务号','submit');
  return form(go,[field('服务号',box('id','',{ required:true,placeholder:'例如 R00001' }))],
    data => location.assign('/evidence?'+qs({ id:data.id.trim() })));
}
async function supervisor(main,signal) {
  const data=await get('supervision',signal);
  if (signal.aborted) return;
  const timeLine=make('div');
  const unfold=button('查看各时段');
  unfold.addEventListener('click',async () => {
    unfold.disabled=true;
    try {
      const { pulseView }=await import('./pulse-view.js');
      if (!signal.aborted) await pulseView(timeLine,data.revision,data.minute,signal);
      unfold.hidden=true;
    } catch (error) {
      if (!signal.aborted) timeLine.replaceChildren(stateText(error.message,true));
    } finally { unfold.disabled=false; }
  });
  const waits=button('查看当时尚未领取');
  const waitPanel=make('div');
  waits.addEventListener('click',async () => {
    waits.disabled=true;
    try {
      const mod=await import('./wait-review.js');
      if (!signal.aborted) await mod.openQueue(waitPanel,data.revision,signal);
      waits.hidden=true;
    } catch (error) {
      if (!signal.aborted) waitPanel.replaceChildren(stateText(error.message,true));
    } finally { waits.disabled=false; }
  });
  const docket=button('分页查看班次原据');
  const events=make('div');
  docket.addEventListener('click',async () => {
    docket.disabled=true;
    try {
      const trace=await import('./event-trace.js');
      if (!signal.aborted) await trace.expand(events,data.revision,signal);
      docket.hidden=true;
    } catch (error) {
      if (!signal.aborted) events.replaceChildren(stateText(error.message,true));
    } finally { docket.disabled=false; }
  });
  main.replaceChildren(make('h1',{},'班次复盘'),make('p',{},'第 '+data.revision+' 版 · '+minute(data.minute)),
    numbers(data),panel(laneTable(data)),panel(noticeTable(data)),panel(make('h2',{},'按号查证'),seek()),
    panel(unfold,timeLine),panel(waits,waitPanel),panel(docket,events));
}
async function detail(main,signal) {
  const id=new URLSearchParams(location.search).get('id');
  const evidence=await get('archive?'+qs({ id }),signal);
  if (signal.aborted) return;
  const journal=table('服务办理事件',['版次','发生时点','动作','岗位'],
    evidence.trail.map(row => [row.seq,minute(row.minute),row.label,row.seat]));
  const show=button('查阅咨询上下文');
  const transcripts=make('div');
  show.addEventListener('click',async () => {
    show.disabled=true;
    try {
      const { unfold }=await import('./transcript.js');
      if (signal.aborted) return;
      await unfold(transcripts,{ id,version:evidence.revision,signal });
      show.hidden=true;
    } catch (error) {
      if (!signal.aborted) transcripts.replaceChildren(stateText(error.message,true));
    } finally { show.disabled=false; }
  });
  main.replaceChildren(make('h1',{},evidence.id+' · 受理凭据'),panel(make('p',{},evidence.title+' · '+evidence.status),
    stats([['开始',minute(evidence.created)],['入队',minute(evidence.queued)],['首次人工',minute(evidence.claimed)],
      ['首次等待',evidence.firstWait],['办结',minute(evidence.closed)]]),
    evidence.facilityName && make('p',{},'相关设施：'+evidence.facilityName),
    evidence.deferred !== null && evidence.deferred !== undefined
      ? make('p',{},'第 '+evidence.deferred+' 分钟按公告 '+evidence.notice+' 暂缓，'+
        (evidence.resumed === null || evidence.resumed === undefined
          ? '当前仍在暂缓，恢复后回到原顺位。' : '第 '+evidence.resumed+' 分钟恢复，顺位按原入队次序。'))
      : null,
    evidence.reason && make('p',{},evidence.reason),evidence.result && make('p',{},evidence.result)),
    panel(journal),panel(show,transcripts),link('返回班次复盘','/report'));
}
export async function show(main,path,signal) {
  if (path === '/evidence') await detail(main,signal);
  else await supervisor(main,signal);
}
