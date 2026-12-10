import { box,button,field,form,make,minute,panel,select,stateText,stats,table } from './ui.js';
import { get,write } from './http-client.js';

import { conversation } from './transcript.js';

function current(view,commit) {
  const item=view.active;
  if (!item) return panel(make('h2',{},'当前接待'),stateText('本坐席暂未接待。'));
  const seat=view.seat;
  const base={ id:item.id,seat,revision:view.revision };
  const clock=() => box('minute',view.minute,{ type:'number',min:view.minute,max:1440,step:1,required:true });
  const response=form(button('记录人工答复','submit'),[
    field('人工回复',box('summary','',{ required:true,maxlength:160 })),
    field('答复分钟',clock()),
  ],data => commit({ ...base,action:'reply',minute:Number(data.minute),summary:data.summary }));
  const finish=form(button('确认办结','submit'),[
    field('办理结果',box('summary','',{ required:true,maxlength:160 })),
    field('办结分钟',clock()),
  ],data => commit({ ...base,action:'resolve',minute:Number(data.minute),summary:data.summary }));
  return panel(make('h2',{},'正在接待 '+item.id),make('p',{},item.category+' · '+item.reason),
    stats([['首次办理',minute(item.claimed)],['排队时间',item.waited+' 分钟']]),
    item.noticeAtClaim ? make('p',{ class:'notice live' },
      '领取时'+item.noticeAtClaim.facilityName+'公告已生效：'+item.noticeAtClaim.body
      +' 该来件已在本席位接待，不会被移除。') : null,
    conversation(item.messages),
    make('div',{ class:'fields' },response,finish));
}
function waiting(view,commit) {
  const pick=button('领取队首');
  pick.disabled=Boolean(view.active || !view.next);
  pick.addEventListener('click',async () => {
    if (pick.disabled) return;
    pick.disabled=true;
    try { await commit({ id:view.next,action:'claim',revision:view.revision,minute:view.minute,seat:view.seat }); }
    finally { pick.disabled=false; }
  });
  const rows=view.waiting.map(row => [row.id,row.category,row.priority ? '优先':'普通',
    minute(row.queued),row.waited+' 分钟',row.notice ? row.notice.body : '—']);
  const held=view.deferred.map(row => [row.id,row.category,row.facilityName,row.hold]);
  return panel(make('h2',{},'等待接待'),
    rows.length ? table('待接待队列',['服务号','类别','顺序','入队','已等待','当班公告'],rows)
      : stateText('没有待接咨询。'),
    make('p',{},view.next ? '队首 '+view.next+' 当前可领取：未被暂缓且在本岗位技能范围内。'
      : '当前没有可领取来件；被公告暂缓的原号保留班次序，不能领取。'),
    pick,
    held.length ? table('按公告暂缓中的原号',['服务号','类别','设施','说明'],held) : null);
}
function notices(view,commit) {
  const facility=select('facility',view.facilities.map(row => [row.id,row.label]));
  const body=box('body','',{ maxlength:120,required:true,placeholder:'例如：一号电梯今日检修，预计 18 时恢复' });
  const publish=form(button('刊发当班公告','submit'),[
    make('div',{ class:'fields' },field('影响设施',facility)),
    field('公告正文',body),
  ],data => commit({ action:'publishNotice',seat:view.seat,revision:view.revision,
    minute:view.minute,facility:data.facility,body:data.body }));
  const rows=view.notices.map(row => {
    const withdraw=button(row.active ? '撤回公告' : '不可撤回');
    withdraw.disabled=!row.active;
    withdraw.addEventListener('click',() => commit({ action:'withdrawNotice',id:row.id,seat:view.seat,
      revision:view.revision,minute:view.minute }));
    return [row.id,row.facilityName,row.body,minute(row.published),
      row.active ? '生效中' : '已撤回',row.queued,row.deferred,withdraw];
  });
  return panel(make('h2',{},'设施公告'),publish,
    rows.length ? table('当班公告',['编号','设施','正文','刊发','状态','等待中','已暂缓','操作'],rows)
      : stateText('本班尚未刊发设施公告。'));
}
export async function show(main,seat,signal) {
  const feedback=make('div',{ 'aria-live':'polite' });
  const content=make('div');
  const refresh=button('更新坐席');
  main.replaceChildren(content,feedback,refresh);
  async function update() {
    const view=await get('seat?id='+encodeURIComponent(seat),signal);
    if (signal.aborted) return;
    content.dataset.seatRevision=view.revision;
    content.replaceChildren(make('h1',{},view.name),make('p',{},'演练时钟 '+minute(view.minute)),
      current(view,commit),waiting(view,commit),notices(view,commit));
  }
  let busy=false;
  async function commit(body) {
    if (busy) return;
    busy=true;
    try {
      const result=await write(body);
      if (signal.aborted) return;
      feedback.replaceChildren(stateText('第 '+result.revision+' 版已确认 · '+result.id));
      await update();
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true));
    } finally { busy=false; }
  }
  refresh.addEventListener('click',async () => {
    refresh.disabled=true;
    try { await update(); }
    catch (error) { if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true)); }
    finally { refresh.disabled=false; }
  });
  await update();
}
