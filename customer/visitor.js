import { entryPanel } from './intake-page.js';
import { box,button,field,form,make,minute,panel,stateText,stats } from './ui.js';
import { get,qs,read,write } from './http-client.js';

const stored='contact-current-case';
function previous() {
  try {
    const value=JSON.parse(sessionStorage.getItem(stored) ?? 'null');
    return value && typeof value.id === 'string' && typeof value.proof === 'string' ? value : undefined;
  } catch { return undefined; }
}
function description(view) {
  if (view.phase === 'queued') return view.reason + '。当前第 '+view.position+' 位。';
  if (view.phase === 'deferred') return view.deferReason + '。当前顺位保持第 '+view.position+' 位，恢复后按原顺序接待。';
  if (view.phase === 'active') return '坐席已在 '+minute(view.claimed)+' 接待。';
  if (view.phase === 'resolved' || view.phase === 'left') return view.result;
  return view.article;
}

// 一笔来件的固定版面：公告区从首屏起就保留空间，后续只更新文字与按钮可用性，
// 因此公告到达不会推动下方内容，也不会让正在操作的原按钮失去位置。
function caseView(view,{ send,leave,proof,signal }) {
  const status=make('h2');
  const summary=make('p',{ class:'description' });
  const facts=stats([['服务号',''],['受理方向',''],['相关设施',''],['申请时间',''],['入队时间','']]);
  const latest=make('p',{ class:'latest' });
  const controlArea=make('div');
  const readingArea=make('div');
  const noticeBody=make('div',{ class:'notice-body' });
  const noticeHeading=make('h2',{},'设施公告');
  const noticePanel=panel(noticeHeading,noticeBody);
  noticePanel.classList.add('notice');
  const node=panel(status,summary,facts,latest,controlArea,readingArea,noticePanel);
  const controls={};

  let latestView=view;
  const carry=button('继续等待');
  const defer=button('暂缓等待');
  const resume=button('恢复等待');
  const noticeActions=make('div',{ class:'actions notice-actions' },carry,defer,resume);
  const noticeHead=make('div',{ class:'notice-head' },noticeHeading,noticeActions);
  noticePanel.replaceChildren(noticeHead,noticeBody);
  const act=action => send({ action,id:latestView.id,revision:latestView.revision,minute:latestView.minute });
  carry.addEventListener('click',() => act('keepWaiting'));
  defer.addEventListener('click',() => act('defer'));
  resume.addEventListener('click',() => act('resume'));

  function buildControls(current) {
    controlArea.replaceChildren();
    readingArea.replaceChildren();
    if (current.phase === 'self') {
      const time=box('minute',current.minute,{ type:'number',min:current.minute,max:1440,step:1,required:true });
      const note=box('summary','',{ maxlength:160,required:true });
      const data={ revision:current.revision,id:current.id };
      const human=button('转人工');
      human.addEventListener('click',() => time.reportValidity() && send({ ...data,action:'request',minute:Number(time.value) }));
      const solved=button('已经解决');
      solved.addEventListener('click',() => time.reportValidity() && send({ ...data,action:'closeSelf',minute:Number(time.value) }));
      controlArea.append(form(button('继续补充','submit'),
        [field('办理分钟',time),field('补充问题',note)],fields =>
          send({ ...data,action:'retry',summary:fields.summary,minute:Number(fields.minute) })),
        make('div',{ class:'actions' },human,solved));
      controls.request=human;
    }
    if (current.phase === 'queued') {
      const back=button('离开队列');
      back.addEventListener('click',() => send({ action:'abandon',id:current.id,revision:current.revision,minute:current.minute }));
      controlArea.append(back);
    }
    if (current.phase === 'resolved' || current.phase === 'left') {
      const start=button('开始新的咨询');
      start.addEventListener('click',leave);
      controlArea.append(start);
    }
    if (true) {
      const open=button('查看本次咨询记录');
      const target=make('div');
      open.addEventListener('click',async () => {
        open.disabled=true;
        try {
          const { unfold }=await import('./transcript.js');
          if (signal.aborted) return;
          await unfold(target,{ id:current.id,proof,version:current.revision,signal });
          open.hidden=true;
        } catch (error) {
          if (!signal.aborted) target.replaceChildren(stateText(error.message,true));
        } finally { open.disabled=false; }
      });
      readingArea.append(open,target);
    }
  }
  function paintNotice(current) {
    noticePanel.dataset.notice=current.notice?.id ?? '';
    noticeBody.replaceChildren();
    noticeHeading.textContent=current.facilityName ? current.facilityName+'当班说明' : '设施公告';
    noticePanel.classList.toggle('notice-live',Boolean(current.notice));
    carry.hidden=true; defer.hidden=true; resume.hidden=true;
    carry.disabled=false;
    if (!current.facility) {
      noticeBody.append(make('p',{},'本次咨询未关联具体设施。'));
      return;
    }
    if (current.phase === 'deferred') {
      noticeBody.append(make('p',{ class:'notice-text' },current.deferred?.notice?.body ?? '已按公告暂缓。'),
        make('p',{},'暂缓不改变原顺位；恢复后仍按原先后关系接待。'));
      resume.hidden=false;
      return;
    }
    if (current.phase === 'active' || current.phase === 'resolved') {
      const quoted=current.noticeAtClaim ?? (current.phase === 'active' ? current.notice : null);
      if (quoted) {
        noticeBody.append(make('p',{ class:'notice-text' },quoted.body),
          make('p',{},current.phase === 'active'
            ? '公告到达时这笔来件已由坐席领取，仍在原席位接待，不会被移出。'
            : '公告期间这笔来件已完成接待，不会被移出。'));
      } else {
        noticeBody.append(make('p',{},current.phase === 'active'
          ? '坐席已接待，公告不再改变本次办理。' : '本次办理已结束。'));
      }
      return;
    }
    if (current.phase === 'left') {
      noticeBody.append(make('p',{},'本次咨询已离队。'));
      return;
    }
    if (current.notice) {
      noticeBody.append(make('p',{ class:'notice-text' },current.notice.body),
        make('p',{},'如非紧急，可选择暂缓等待；恢复后仍按原顺位接待。'));
      const kept=current.keepNotice === current.notice.id;
      carry.hidden=false; defer.hidden=false;
      carry.disabled=kept;
      carry.textContent=kept ? '已选择继续等待' : '继续等待';
      return;
    }
    noticeBody.append(make('p',{},'本设施暂无当班公告。'));
  }
  let phase;
  function update(current) {
    latestView=current;
    status.textContent=current.status;
    summary.textContent=description(current);
    const values=[current.id,current.lane,current.facilityName ?? '—',
      minute(current.created),minute(current.queued)];
    facts.querySelectorAll('dd').forEach((item,index) => { item.textContent=values[index] ?? '—'; });
    latest.textContent=current.latest?.body ?? '';
    latest.hidden=!current.latest;
    if (phase !== current.phase) {
      phase=current.phase;
      buildControls(current);
    }
    paintNotice(current);
    node.dataset.casePhase=current.phase;
  }
  update(view);
  return { node,update };
}

export async function visitor(main,signal) {
  let credential=previous();
  let pending;
  let busy=false;
  let etag;
  let readOrder=0;
  let view;
  let screen;
  let pollTimer;
  const feedback=make('div',{ 'aria-live':'polite' });
  const content=make('div',{ class:'customer-body' });
  const refresh=button('读取最新服务状态');
  main.replaceChildren(make('h1',{},'便民转接台'),feedback,content,refresh);

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer=undefined;
  }
  function wantsPolling(value) {
    return Boolean(value?.facility) && ['queued','deferred','active'].includes(value.phase) && !signal.aborted;
  }
  function schedulePoll(value) {
    stopPolling();
    if (!wantsPolling(value) || document.visibilityState === 'hidden') return;
    pollTimer=setTimeout(async () => {
      try { await update(); }
      catch { schedulePoll(view); }
    },4000);
  }
  function draw(next) {
    content.dataset.revision=next.revision;
    const usable=screen && view && next.phase === view.phase;
    if (usable) screen.update(next);
    else {
      screen=caseView(next,{ send:submit,leave,proof:credential.proof,signal });
      content.replaceChildren(screen.node);
    }
    view=next;
  }
  async function update(force=false) {
    const turn=++readOrder;
    stopPolling();
    if (!credential) {
      const home=await get('home',signal);
      if (signal.aborted || turn !== readOrder) return;
      content.replaceChildren(entryPanel(home,submit));
      content.dataset.revision=home.revision;
      return;
    }
    const headers={ 'X-Service-Proof':credential.proof };
    if (!force && etag) headers['If-None-Match']=etag;
    const result=await read('customer?'+qs({ id:credential.id }),{ signal,headers });
    if (signal.aborted || turn !== readOrder) return;
    if (!result.view) { schedulePoll(view); return; }
    etag=result.etag;
    draw(result.view);
    schedulePoll(result.view);
  }
  async function leave() {
    stopPolling();
    credential=undefined;
    etag=undefined;
    view=undefined;
    screen=undefined;
    sessionStorage.removeItem(stored);
    feedback.replaceChildren();
    try { await update(); } catch (error) { problem(error); }
  }
  function problem(error) {
    if (signal.aborted) return;
    if (!(error instanceof TypeError)) pending=undefined;
    const retry=button('重试上次提交');
    retry.addEventListener('click',transmit);
    feedback.replaceChildren(stateText(pending ? '当前连接中断，原提交尚待确认。' : error.message,true),
      ...(pending ? [retry]:[]));
  }
  async function transmit() {
    if (!pending || busy) return;
    busy=true;
    try {
      const result=await write(pending.body,pending.id);
      const proof=pending.body.proof;
      pending=undefined;
      if (signal.aborted) return;
      if (!credential) {
        credential={ id:result.id,proof };
        sessionStorage.setItem(stored,JSON.stringify(credential));
      }
      feedback.replaceChildren(stateText('办理已确认 · '+result.id));
      await update(true);
    } catch (error) { problem(error); }
    finally { busy=false; }
  }
  function submit(body) {
    if (pending || busy) return;
    pending={ body:{ ...body,proof:credential?.proof ?? body.proof },id:crypto.randomUUID() };
    return transmit();
  }
  refresh.addEventListener('click',async () => {
    if (busy) return;
    refresh.disabled=true;
    try { await update(true); }
    catch (error) {
      if (!signal.aborted) feedback.prepend(stateText('无法读取，请检查连接后重试。',true));
    } finally { refresh.disabled=false; }
  });
  addEventListener('pagehide',stopPolling,{ once:true });
  try { await update(); } catch (error) { problem(error); }
}
