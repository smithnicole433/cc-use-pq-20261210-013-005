import { createHash } from 'node:crypto';
import { classify, guide, neededAfter } from '../intake/decision.js';
import { events,facilities,seats,services } from '../intake/service.js';
import { activeNotice,noticeFacts } from './notices.js';
import { entry,integer,requestId,requireWhen,text } from './rules.js';
import { selectable } from './queue.js';

export function initial() {
  return { minute:0,revision:0,next:1,nextNotice:1,calls:{},notices:[],trail:[] };
}

export const digest = value => createHash('sha256').update(value).digest('hex');

export function authenticate(state,id,proof) {
  const call=entry(state.calls,id,'服务凭证');
  requireWhen(typeof proof === 'string' && digest(proof) === call.proof,'proof','服务凭证不匹配',403);
  return call;
}

function recordMessage(call,actor,minute,body) {
  call.messages.push({ serial:call.messages.length+1,actor,minute,body });
}
function route(call,minute,reason) {
  call.queued=minute;
  call.queueReason=reason;
  call.phase='queued';
  call.reason=reason;
}
function expect(call,phase) {
  requireWhen(call.phase === phase,'phase','这笔服务已经推进，请刷新',409,{ current:call.phase });
}
function chooseFacility(raw,required) {
  if (raw.facility === undefined || raw.facility === null || raw.facility === '') {
    requireWhen(!required,'facility','请选择相关设施',422);
    return null;
  }
  entry(facilities,raw.facility,'设施');
  return raw.facility;
}
function bindFacility(call,raw) {
  if (call.facility !== null || raw.facility === undefined) return;
  call.facility=chooseFacility(raw,false);
}
function noticeFor(state,call) {
  return call.facility ? activeNotice(state,call.facility) : null;
}
function dutySeat(raw) {
  entry(seats,raw.seat,'坐席');
  return raw.seat;
}
function noticeById(state,id) {
  const notice=state.notices.find(row => row.id === id);
  requireWhen(notice,'missing','找不到设施公告',404);
  return notice;
}
function callTrail(call) {
  return { id:call.id,lane:call.lane,phase:call.phase,seat:call.seat };
}
function noticeTrail(notice,seat) {
  return { id:notice.id,lane:null,phase:'notice',seat:seat ?? notice.seat };
}

function start(state,raw) {
  entry(services,raw.category,'服务类别');
  requireWhen(['ordinary','urgent','dispute'].includes(raw.need),'need','请选择咨询情形');
  requestId(raw.proof);
  const facility=chooseFacility(raw,false);
  const serial=state.next++;
  const id='R'+String(serial).padStart(5,'0');
  const choice=classify(raw.category,raw.need);
  const call={ id,serial,proof:digest(raw.proof),category:raw.category,lane:choice.lane,rank:choice.rank,
    facility,notice:null,deferred:null,resumed:null,deferReason:null,keepNotice:null,queueReason:null,
    phase:'self',created:raw.minute,queued:null,claimed:null,closed:null,seat:null,reason:null,
    attempts:0, messages:[],result:null };
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'咨询说明'));
  if (choice.queue) route(call,raw.minute,choice.reason);
  else {
    call.attempts=1;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  state.calls[id]=call;
  return { primary:callTrail(call) };
}

function retry(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  bindFacility(call,raw);
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'补充说明'));
  if (neededAfter(call.attempts)) route(call,raw.minute,'自助两次未解决');
  else {
    call.attempts++;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  return { primary:callTrail(call) };
}

function request(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  bindFacility(call,raw);
  route(call,raw.minute,'顾客选择人工');
  return { primary:callTrail(call) };
}

function closeSelf(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  call.phase='resolved';
  call.closed=raw.minute;
  call.result='自助问题已解决';
  return { primary:callTrail(call) };
}

function abandon(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  call.phase='left';
  call.closed=raw.minute;
  call.result='访客主动离队';
  return { primary:callTrail(call) };
}

function claim(state,raw) {
  dutySeat(raw);
  const call=selectable(state,raw.seat);
  requireWhen(call.id === raw.id,'changed','队首已更新，请重新读取',409,{ next:call.id });
  call.phase='active';
  call.seat=raw.seat;
  call.claimed=raw.minute;
  call.noticeAtClaim=noticeFor(state,call)?.id ?? null;
  return { primary:callTrail(call) };
}

function byAgent(state,raw) {
  const call=entry(state.calls,raw.id,'接待项');
  expect(call,'active');
  requireWhen(call.seat === raw.seat,'seat','本服务由另一坐席接待',403);
  return call;
}
function reply(state,raw) {
  const call=byAgent(state,raw);
  recordMessage(call,'agent',raw.minute,text(raw.summary,'接待回复'));
  return { primary:callTrail(call) };
}
function resolve(state,raw) {
  const call=byAgent(state,raw);
  requireWhen(call.messages.some(row => row.actor === 'agent'),'reply','需要先记录一次人工答复',409);
  call.result=text(raw.summary,'处理结果');
  call.phase='resolved';
  call.closed=raw.minute;
  return { primary:callTrail(call) };
}

function publishNotice(state,raw) {
  dutySeat(raw);
  const facility=chooseFacility(raw,true);
  requireWhen(!activeNotice(state,facility),'notice','该设施已有在发生效的公告，请先撤回',409);
  const id='N'+String(state.nextNotice++).padStart(4,'0');
  const notice={ id,seq:state.nextNotice-1,facility,body:text(raw.body,'公告说明',120),
    published:raw.minute,withdrawn:null,active:true,seat:raw.seat };
  state.notices.push(notice);
  return { primary:noticeTrail(notice) };
}

function withdrawNotice(state,raw) {
  dutySeat(raw);
  const notice=noticeById(state,raw.id);
  requireWhen(notice.active,'notice','该公告已经撤回',409);
  notice.active=false;
  notice.withdrawn=raw.minute;
  const restored=[];
  for (const call of Object.values(state.calls)) {
    if (call.phase !== 'deferred' || call.notice !== notice.id) continue;
    call.phase='queued';
    call.resumed=raw.minute;
    call.reason=call.queueReason ?? call.reason;
    restored.push(call.id);
  }
  return {
    primary:noticeTrail(notice),
    extra:restored.map(id => ({ id,lane:state.calls[id].lane,phase:'queued',seat:null,action:'resume' })),
  };
}

function defer(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  requireWhen(call.facility,'facility','该咨询未关联设施，不能按设施公告暂缓',409);
  const notice=noticeFor(state,call);
  requireWhen(notice,'notice','该设施当前没有生效中的公告',409);
  call.phase='deferred';
  call.notice=notice.id;
  call.deferred=raw.minute;
  call.deferReason='按公告 '+notice.id+' 暂缓，仍保留原顺位';
  return { primary:callTrail(call) };
}

function resume(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'deferred');
  call.phase='queued';
  call.resumed=raw.minute;
  call.reason=call.queueReason ?? call.reason;
  return { primary:callTrail(call) };
}

function keepWaiting(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  requireWhen(call.facility,'facility','该咨询未关联设施，不能按设施公告选择',409);
  const notice=noticeFor(state,call);
  requireWhen(notice,'notice','该设施当前没有生效中的公告',409);
  call.keepNotice=notice.id;
  return { primary:callTrail(call) };
}

const work={ start,retry,request,closeSelf,abandon,claim,reply,resolve,
  publishNotice,withdrawNotice,defer,resume,keepWaiting };

export function execute(before,raw) {
  requireWhen(raw.revision === before.revision,'stale','办理状态有更新，请读取最新结果',409,{ revision:before.revision });
  integer(raw.minute,'现场分钟',before.minute,1440);
  const command=entry(work,raw.action,'办理入口');
  const state=structuredClone(before);
  const outcome=command(state,raw);
  state.minute=raw.minute;
  const entries=[{ action:raw.action,...outcome.primary },...(outcome.extra ?? [])];
  let seq=state.revision;
  for (const item of entries) {
    seq=++state.revision;
    state.trail.push({ seq,id:item.id,minute:state.minute,action:item.action,label:events[item.action],
      lane:item.lane,phase:item.phase,seat:item.seat ?? null });
  }
  return { state, receipt:{ revision:seq,id:outcome.primary.id,phase:outcome.primary.phase,minute:raw.minute } };
}
