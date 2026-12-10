import assert from 'node:assert/strict';
import test from 'node:test';
import { execute } from '../handoff/actions.js';
import { archive,customer,desk,supervision } from '../handoff/projections.js';
import { ordered,placement,retained } from '../handoff/queue.js';
import { waitMarks } from '../handoff/wait-marks.js';
import { scenario } from './scenario.js';

function publish(app,facility='lift',body='一号电梯今日检修，预计 18 时恢复',seat='G1',minute=app.read().minute) {
  const receipt=app.step('publishNotice',{ seat,facility,body,minute });
  assert.equal(receipt.id,'N0001');
  return receipt;
}
function defer(app,id,minute) {
  return app.step('defer',{ id,minute });
}
const noticeBody='一号电梯今日检修，预计 18 时恢复';

test('公告只随设施关联送达，无关咨询和另一设施的正文为零',() => {
  const app=scenario();
  const lift=app.start('other','ordinary',1,'lift');
  const unrelated=app.start('other','ordinary',2);
  const another=app.start('other','ordinary',2,'water');
  const bound=app.start('move','ordinary',3);
  app.step('retry',{ id:bound,facility:'lift',minute:4,summary:'补登电梯关联' });
  publish(app);
  const affected=customer(app.read(),lift,app.proof(lift));
  assert.equal(affected.facility,'lift');
  assert.equal(affected.notice.body,noticeBody);
  assert.equal(affected.position,1);
  const late=customer(app.read(),bound,app.proof(bound));
  assert.equal(late.phase,'self');
  assert.equal(late.notice.body,noticeBody);
  const plain=customer(app.read(),unrelated,app.proof(unrelated));
  assert.equal(plain.notice,null);
  assert.equal(plain.facility,null);
  assert.equal(JSON.stringify(plain).includes('一号电梯'),false);
  const other=customer(app.read(),another,app.proof(another));
  assert.equal(other.facility,'water');
  assert.equal(other.notice,null);
  assert.equal(JSON.stringify(other).includes('一号电梯'),false);
});

test('暂缓不改变原顺位，恢复后仍排在后来者之前，另一件无关来件不受影响',() => {
  const app=scenario();
  const early=app.start('other','ordinary',1,'lift');
  const sibling=app.start('other','ordinary',2);
  const later=app.start('other','ordinary',3,'lift');
  publish(app);
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[early,sibling,later]);
  assert.equal(customer(app.read(),early,app.proof(early)).position,1);
  defer(app,early,5);
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[sibling,later]);
  assert.deepEqual(retained(app.read(),'general').map(row => row.id),[early]);
  assert.equal(customer(app.read(),early,app.proof(early)).phase,'deferred');
  assert.equal(customer(app.read(),early,app.proof(early)).position,1);
  assert.equal(customer(app.read(),later,app.proof(later)).position,3);
  assert.equal(customer(app.read(),sibling,app.proof(sibling)).position,2);
  assert.equal(desk(app.read(),'G1').next,sibling);
  app.reject('claim',{ id:early,seat:'G1',minute:6 },'changed',409);
  assert.equal(app.read().calls[early].phase,'deferred');
  app.step('resume',{ id:early,minute:7 });
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[early,sibling,later]);
  assert.equal(customer(app.read(),early,app.proof(early)).position,1);
  assert.equal(customer(app.read(),sibling,app.proof(sibling)).position,2);
  assert.equal(customer(app.read(),sibling,app.proof(sibling)).notice,null);
});

test('公告撤回时先确认的暂缓自动接续原承诺，被领取者留在原席位并得到解释',() => {
  const app=scenario();
  const waiting=app.start('other','ordinary',1,'lift');
  const taken=app.start('other','ordinary',2,'lift');
  publish(app);
  defer(app,waiting,3);
  app.step('claim',{ id:taken,seat:'G1',minute:4 });
  const held=customer(app.read(),taken,app.proof(taken));
  assert.equal(held.phase,'active');
  assert.equal(held.noticeAtClaim.body,noticeBody);
  assert.equal(held.noticeAtClaim.facilityName,'一号电梯');
  assert.equal(held.position,null);
  assert.equal(desk(app.read(),'G1').active.id,taken);
  assert.equal(desk(app.read(),'G1').active.noticeAtClaim.received,true);
  const withdrawn=app.step('withdrawNotice',{ id:'N0001',seat:'G1',minute:5 });
  assert.equal(withdrawn.phase,'notice');
  const restored=customer(app.read(),waiting,app.proof(waiting));
  assert.equal(restored.phase,'queued');
  assert.equal(restored.resumed,5);
  assert.equal(restored.position,1);
  assert.equal(app.read().calls[taken].phase,'active');
  assert.equal(app.read().calls[taken].seat,'G1');
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[waiting]);
  assert.deepEqual(desk(app.read(),'G1').deferred,[]);
  app.step('reply',{ id:taken,seat:'G1',minute:6,summary:'公告期间已处理' });
  app.step('resolve',{ id:taken,seat:'G1',minute:7,summary:'处理完毕' });
  assert.equal(archive(app.read(),taken).result,'处理完毕');
});

test('撤回后仍可主动恢复，主管与岗位都能说明原号可否领取',() => {
  const app=scenario();
  const id=app.start('other','ordinary',1,'lift');
  publish(app);
  defer(app,id,3);
  let board=supervision(app.read()).boards.find(row => row.id === 'general');
  assert.equal(board.waiting,0);
  assert.equal(board.held.length,1);
  assert.deepEqual(board.held.map(row => [row.id,row.hold]),[[id,'公告暂缓，恢复后回到原顺位']]);
  assert.deepEqual(board.held.map(row => row.facility),['lift']);
  assert.equal(supervision(app.read()).summary.deferred,1);
  const queue=desk(app.read(),'G1');
  assert.equal(queue.next,null);
  assert.equal(queue.waiting.length,0);
  assert.deepEqual(queue.deferred.map(row => row.id),[id]);
  assert.equal(queue.deferred[0].claimable,false);
  app.reject('claim',{ id,seat:'G1',minute:4 },'empty',409);
  const marks=waitMarks(app.read());
  assert.deepEqual(marks.queue.map(row => [row.id,row.held,row.hold]),
    [[id,true,'公告暂缓，恢复后回到原顺位']]);
  app.step('resume',{ id,minute:4 });
  board=supervision(app.read()).boards.find(row => row.id === 'general');
  assert.deepEqual(board.queued,[id]);
  assert.equal(desk(app.read(),'G1').next,id);
  assert.equal(desk(app.read(),'G1').waiting[0].notice.body,noticeBody);
  assert.equal(placement(app.read(),app.read().calls[id]),1);
});

test('未关联设施或公告已撤回时不能暂缓，竞争下只有一个动作生效',() => {
  const app=scenario();
  const plain=app.start('other','ordinary',1);
  app.reject('defer',{ id:plain,minute:2 },'facility',409);
  app.reject('keepWaiting',{ id:plain,minute:2 },'facility',409);
  const lift=app.start('other','ordinary',2,'lift');
  app.reject('defer',{ id:lift,minute:4 },'notice',409);
  publish(app);
  app.reject('publishNotice',{ seat:'G1',facility:'lift',body:'重复公告',minute:4 },'notice',409);
  app.step('abandon',{ id:plain,minute:5 });
  const claimBody=app.body('claim',{ id:lift,seat:'G1',minute:6 });
  const deferBody=app.body('defer',{ id:lift,minute:6 });
  const claimed=execute(app.read(),claimBody);
  assert.equal(claimed.state.calls[lift].phase,'active');
  assert.throws(() => execute(claimed.state,{ ...deferBody,revision:claimed.state.revision }),{ code:'phase' });
  const deferred=execute(app.read(),deferBody);
  assert.equal(deferred.state.calls[lift].phase,'deferred');
  assert.throws(() => execute(deferred.state,{ ...claimBody,revision:deferred.state.revision }),{ code:'empty' });

  const second=scenario();
  const gone=second.start('other','ordinary',1,'lift');
  publish(second);
  second.step('withdrawNotice',{ id:'N0001',seat:'G1',minute:3 });
  second.reject('defer',{ id:gone,minute:4 },'notice',409);
  second.reject('withdrawNotice',{ id:'N0001',seat:'G1',minute:4 },'notice',409);
  assert.equal(customer(second.read(),gone,second.proof(gone)).notice,null);
});

test('继续等待保留原顺位且不生成暂缓，公告撤回不影响其原有次序',() => {
  const app=scenario();
  const kept=app.start('other','ordinary',1,'lift');
  const plain=app.start('other','ordinary',2);
  publish(app);
  app.step('keepWaiting',{ id:kept,minute:3 });
  assert.equal(customer(app.read(),kept,app.proof(kept)).keepNotice,'N0001');
  assert.equal(customer(app.read(),kept,app.proof(kept)).phase,'queued');
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[kept,plain]);
  assert.equal(supervision(app.read()).summary.deferred,0);
  app.step('withdrawNotice',{ id:'N0001',seat:'G1',minute:4 });
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[kept,plain]);
  assert.equal(customer(app.read(),kept,app.proof(kept)).resumed,null);
});
