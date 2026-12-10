import { facilities } from '../intake/service.js';

export function facilityName(id) {
  return id && facilities[id] ? facilities[id].name : null;
}
export function activeNotice(state,facility) {
  if (!facility) return null;
  for (let index=state.notices.length-1;index >= 0;index--) {
    const notice=state.notices[index];
    if (notice.facility === facility && notice.active) return notice;
  }
  return null;
}
export function noticeFacts(notice) {
  return {
    id:notice.id,facility:notice.facility,facilityName:facilityName(notice.facility),
    body:notice.body,published:notice.published,withdrawn:notice.withdrawn,active:notice.active,
  };
}
export function noticeChoice(notice) {
  return { id:notice.id,seq:notice.seq,facility:notice.facility,
    facilityName:facilityName(notice.facility),body:notice.body,published:notice.published };
}
