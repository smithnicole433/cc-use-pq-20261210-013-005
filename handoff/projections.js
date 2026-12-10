import { facilityName,noticeChoice,noticeFacts } from './notices.js';
import { facilities,lanes, phases, services } from '../intake/service.js';
import { guide } from '../intake/decision.js';
import { authenticate } from './actions.js';
import { ordered,placement,taskLane } from './queue.js';
import { entry,integer } from './rules.js';

function title(call) {
  return services[call.category].name;
}

export function customer(state,id,proof) {
  const call=authenticate(state,id,proof);
  const notice=call.facility ? state.notices.find(row => row.active && row.facility === call.facility) : null;
  const bound=call.notice ? state.notices.find(row => row.id === call.notice) : null;
  const claimNotice=call.noticeAtClaim ? state.notices.find(row => row.id === call.noticeAtClaim) : null;
  const noticeAtClaim=noticeAtClaimView(call,claimNotice);
  return {
    revision:state.revision,minute:state.minute,id,
    category:title(call),status:phases[call.phase],phase:call.phase,lane:lanes[call.lane],
    reason:call.reason, position:placement(state,call), created:call.created, queued:call.queued,
    claimed:call.claimed,closed:call.closed,result:call.result,attempts:call.attempts,
    facility:call.facility,facilityName:facilityName(call.facility),
    notice:notice ? noticeChoice(notice) : null,
    deferred:call.phase === 'deferred' ? {
      at:call.deferred,notice:noticeChoice(bound ?? notice),kept:Boolean(call.keepNotice),
    } : null,
    deferReason:call.phase === 'deferred' ? call.deferReason : null,
    resumed:call.resumed,
    noticeAtClaim,
    article:call.phase === 'self' ? guide(call.category).article : null,
    keepNotice:call.keepNotice,
    latest:call.messages.at(-1),
  };
}
function noticeAtClaimView(call,notice) {
  if (!notice) return null;
  return { ...noticeChoice(notice),received:true,at:call.claimed };
}

function noticeLane(state) {
  return state.notices.map(notice => {
    const affected=Object.values(state.calls).filter(call => call.facility === notice.facility
      && ['queued','deferred','active'].includes(call.phase));
    return { ...noticeFacts(notice),
      queued:affected.filter(call => call.phase === 'queued').length,
      deferred:affected.filter(call => call.phase === 'deferred').length,
      ids:affected.filter(call => call.phase === 'deferred').map(call => call.id),
    };
  });
}

export function desk(state,seat) {
  const { active,waiting,who }=taskLane(state,seat);
  return {
    revision:state.revision,minute:state.minute,seat,name:who.name,next:waiting[0]?.id ?? null,
    active:active && {
      id:active.id, category:title(active),reason:active.reason,claimed:active.claimed,
      waited:active.claimed-active.queued,messages:active.messages,
      noticeAtClaim:active.noticeAtClaim ? noticeAtClaimView(active,
        state.notices.find(row => row.id === active.noticeAtClaim)) : null,
    },
    waiting:waiting.map(call => ({
      id:call.id,category:title(call),queued:call.queued,priority:call.rank === 0,waited:state.minute-call.queued,
      facility:call.facility,facilityName:facilityName(call.facility),
      notice:noticeForCall(state,call),
    })),
    notices:noticeLane(state),
    facilities:Object.entries(facilities).map(([id,item]) => ({ id,label:item.name })),
    deferred:deferredForLane(state,who),
  };
}
function noticeForCall(state,call) {
  const notice=call.facility
    ? state.notices.find(row => row.active && row.facility === call.facility) : null;
  return notice ? noticeChoice(notice) : null;
}
function deferredForLane(state,who) {
  return Object.values(state.calls).filter(call => call.phase === 'deferred'
    && who.lanes.includes(call.lane)).map(call => ({
      id:call.id,category:title(call),facility:call.facility,facilityName:facilityName(call.facility),
      since:call.deferred,notice:call.notice,claimable:false,
      hold:'公告暂缓，恢复后回到原顺位',
    }));
}

function stats(calls,now) {
  const queued=calls.filter(row => row.queued !== null);
  const attended=queued.filter(row => row.claimed !== null);
  const waits=attended.map(row => row.claimed-row.queued).sort((a,b) => a-b);
  return {
    total:calls.length,everQueued:queued.length,waiting:calls.filter(row => row.phase === 'queued').length,
    deferred:calls.filter(row => row.phase === 'deferred').length,
    inService:calls.filter(row => row.phase === 'active').length,
    resolved:calls.filter(row => row.phase === 'resolved').length,
    selfClosed:calls.filter(row => row.phase === 'resolved' && row.queued === null).length,
    left:calls.filter(row => row.phase === 'left').length,attended:attended.length,
    p90:waits.length ? waits[Math.ceil(waits.length*.9)-1] : null,
    longestOpen:queued.reduce((max,row) => row.phase === 'queued' ? Math.max(max,now-row.queued) : max,0),
  };
}
export function supervision(state) {
  const calls=Object.values(state.calls);
  const summary=stats(calls,state.minute);
  const boards=Object.entries(lanes).map(([id,name]) => ({
    id,name,...stats(calls.filter(row => row.lane === id),state.minute),
    queued:ordered(state,id).map(row => row.id),
    held:calls.filter(row => row.lane === id && row.phase === 'deferred')
      .sort((a,b) => a.rank-b.rank || a.queued-b.queued || a.serial-b.serial)
      .map(row => ({ id:row.id,facility:row.facility,facilityName:facilityName(row.facility),
        since:row.deferred,notice:row.notice,hold:'公告暂缓，恢复后回到原顺位' })),
  }));
  return { revision:state.revision,minute:state.minute,summary,boards,notices:noticeLane(state) };
}

export function archive(state,id) {
  const call=entry(state.calls,id,'服务');
  const { proof,messages,...document }=call;
  const trail=state.trail.filter(row => row.id === id);
  return { ...document, title:title(call), status:phases[call.phase],
    facilityName:facilityName(call.facility),
    firstWait:call.claimed === null ? null : call.claimed-call.queued,
    closeWait:call.closed === null || call.queued === null ? null : call.closed-call.queued,
    trail, revision:state.revision };
}

export function pageFrom(state,params) {
  const version=integer(params.version ?? state.revision,'证据版本',0,state.revision);
  const after=integer(params.after ?? 0,'证据起点',0,version);
  const size=integer(params.size ?? 16,'页长',1,60);
  if (params.id) entry(state.calls,params.id,'服务');
  const select=state.trail.filter(row => row.seq > after && row.seq <= version
    && (!params.id || row.id === params.id));
  const items=select.slice(0,size);
  return { items,version,id:params.id ?? null,next:select.length > size ? items.at(-1).seq : null };
}
