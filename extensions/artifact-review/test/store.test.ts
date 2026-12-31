import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {ReviewStore} from '../src/store.ts';
import {MAX_HTML, validCapture, validNotes, validRect, type Binding, type Capture, type Note, type Outcome} from '../src/model.ts';

const binding: Binding = {agentId: 'test-agent', sessionKey: 'test-session'};
const html = '<h1>café 🧭 漢字</h1>\n';
const hash = 'e3c4f70382b99e9db8e63cc0b75cf9988c2da7ceadf45310e1e1881093fc83d5';
const current = () => {};
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const rect = () => ({x: 0, y: 4, width: 200, height: 30});
const capture = (): Capture => ({v: 1, targets: [{path: 'body > h1:nth-of-type(1)', label: 'café 🧭 漢字', tag: 'h1', rect: rect(), related: ['main']}]});
const note = (n = 1): Note => ({id: uuid(n), comment: 'Make this heading clearer.', capture: capture()});
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9h8AAAAASUVORK5CYII=';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'artifact-review-store-'));
  const handles = new Set<ReviewStore>();
  t.after(() => {
    try { for (const store of handles) store.close(); }
    finally { rmSync(dir, {recursive: true, force: true}); }
  });
  const open = () => { const store = new ReviewStore(dir); handles.add(store); return store; };
  const close = (store: ReviewStore) => { store.close(); handles.delete(store); };
  const store = open();
  const review = store.publish(binding, 'Unicode review', html, hash, 'incarnation-one');
  return {store, review, open, close};
}

function seeded(t: TestContext, notes = [note()]) {
  const f = fixture(t);
  return {...f, review: f.store.save(binding, f.review.id, 0, notes, current)};
}

test('publish preserves exact UTF-8 bytes, hash, title and mutable review state on replay', t => {
  const {store, review} = fixture(t);
  assert.equal(review.html, html);
  assert.equal(review.bytes, 27);
  assert.equal(review.revision, hash);
  assert.equal(review.version, 0);
  const saved = store.save(binding, review.id, 0, [note()], current);
  const replay = store.publish(binding, 'A replacement title must not overwrite', html, hash, 'incarnation-one');
  assert.deepEqual(replay, saved);
  assert.equal(replay.title, 'Unicode review');
  replay.notes[0].comment = 'Only the returned copy changes.';
  replay.binding.sessionKey = 'local-mutation';
  assert.deepEqual(store.get(binding, review.id), saved);
  const changedHtml = html + ' ';
  const changed = store.publish(binding, 'A new revision', changedHtml, sha256(changedHtml), 'incarnation-one');
  assert.notEqual(changed.id, review.id);
  assert.notEqual(changed.revision, review.revision);
  assert.deepEqual(store.get(binding, review.id), saved);
});

test('publish enforces the byte limit, exact digest and nonempty artifact fields', t => {
  const {store} = fixture(t);
  const atLimit = 'é'.repeat(MAX_HTML / 2);
  assert.equal(store.publish(binding, 'Byte boundary', atLimit, sha256(atLimit), 'incarnation-one').bytes, MAX_HTML);
  const tooLarge = atLimit + 'é';
  const cases: [Binding, string, string, string][] = [
    [binding, 'Too large in UTF-8', tooLarge, sha256(tooLarge)],
    [binding, 'Wrong digest', html, '0'.repeat(64)],
    [binding, 'Changed bytes', html + '\n', hash],
    [binding, 'Empty', ' \n', sha256(' \n')],
    [binding, ' ', html, hash],
    [binding, 'x'.repeat(121), html, hash],
    [{...binding, agentId: ''}, 'Title', html, hash],
    [{...binding, sessionKey: ''}, 'Title', html, hash],
  ];
  for (const args of cases) assert.throws(() => store.publish(...args, 'incarnation-one'), /Invalid artifact or SHA-256 mismatch/);
});

test('both agent and session scope isolate every read and mutation', t => {
  const {store, review} = seeded(t);
  const pending = store.begin(binding, review.id, review.version, uuid(90), [uuid(1)], current);
  for (const outsider of [{...binding, agentId: 'other-agent'}, {...binding, sessionKey: 'other-session'}]) {
    assert.throws(() => store.get(outsider, review.id), /another session/);
    assert.throws(() => store.save(outsider, review.id, pending.version, [note(2)], current), /another session/);
    assert.throws(() => store.begin(outsider, review.id, pending.version, uuid(91), [uuid(1)], current), /another session/);
    assert.throws(() => store.outcome(outsider, review.id, pending.version, uuid(90), 'admitted', current), /another session/);
    const separate = store.publish(outsider, 'Their own review', html, hash, 'incarnation-one');
    assert.notEqual(separate.id, review.id);
    assert.deepEqual(separate.notes, []);
  }
  assert.deepEqual(store.get(binding, review.id), pending);
  assert.throws(() => store.get(binding, '../reviews.sqlite'), /Invalid review ID/);
  assert.throws(() => store.get(binding, '0'.repeat(64)), /Review not found/);
});

test('two database handles use version CAS without losing the first writer notes', t => {
  const {store, review, open} = fixture(t);
  const peer = open();
  const stale = peer.get(binding, review.id);
  const first = store.save(binding, review.id, review.version, [note(1)], current);
  assert.throws(() => peer.save(binding, review.id, stale.version, [note(2)], current), /Review changed/);
  assert.throws(() => peer.begin(binding, review.id, stale.version, uuid(90), [uuid(1)], current), /Review changed/);
  assert.deepEqual(peer.get(binding, review.id), first);
  const merged = peer.save(binding, review.id, first.version, [...first.notes, note(2)], current);
  assert.equal(merged.version, first.version + 1);
  assert.deepEqual(store.get(binding, review.id).notes, [note(1), note(2)]);
  const pending = store.begin(binding, review.id, merged.version, uuid(90), [uuid(1)], current);
  assert.throws(() => peer.outcome(binding, review.id, merged.version, uuid(90), 'admitted', current), /Review changed/);
  assert.deepEqual(peer.get(binding, review.id), pending);
});

for (const operation of ['save', 'begin', 'outcome'] as const) {
  for (const revokedAt of [1, 2]) {
    test(operation + ' rolls back when session access is revoked at guard ' + revokedAt, t => {
      const {store, review, open} = seeded(t);
      const before = operation === 'outcome'
        ? store.begin(binding, review.id, review.version, uuid(90), [uuid(1)], current) : review;
      let checks = 0;
      const guard = () => { if (++checks === revokedAt) throw new Error('Session access revoked'); };
      assert.throws(() => {
        if (operation === 'save') return store.save(binding, before.id, before.version, [note(2)], guard);
        if (operation === 'begin') return store.begin(binding, before.id, before.version, uuid(90), [uuid(1)], guard);
        return store.outcome(binding, before.id, before.version, uuid(90), 'admitted', guard);
      }, /Session access revoked/);
      assert.equal(checks, revokedAt);
      assert.deepEqual(open().get(binding, before.id), before);
      const next = store.save(binding, before.id, before.version, before.notes, current);
      assert.equal(next.version, before.version + 1, 'rollback releases the write transaction');
    });
  }
}

test('save is local persistence only: it creates no handoff and invokes no fetch', t => {
  const {store, review} = fixture(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Saving must not send'); });
  let guardCalls = 0;
  const saved = store.save(binding, review.id, 0, [note()], () => { guardCalls++; });
  assert.deepEqual(saved.notes, [note()]);
  assert.deepEqual(saved.attempts, []);
  assert.deepEqual(store.get(binding, review.id), saved);
  assert.equal(guardCalls, 2);
  assert.equal(fetch.mock.callCount(), 0);
});

test('begin is atomic across handles, rejects duplicate request IDs and rolls back mixed batches', t => {
  const {store, review, open} = seeded(t, [note(1), note(2)]);
  const peer = open();
  assert.throws(() => store.begin(binding, review.id, review.version, uuid(90), [uuid(1), uuid(3)], current), /Notes already pending or admitted/);
  assert.deepEqual(peer.get(binding, review.id), review);
  const first = store.begin(binding, review.id, review.version, uuid(90), [uuid(1)], current);
  assert.deepEqual(first.attempts, [{id: uuid(90), noteIds: [uuid(1)], outcome: 'pending'}]);
  assert.throws(() => peer.begin(binding, review.id, review.version, uuid(91), [uuid(1)], current), /Review changed/);
  assert.throws(() => peer.begin(binding, review.id, first.version, uuid(90), [uuid(2)], current), /Handoff already exists/);
  assert.throws(() => peer.begin(binding, review.id, first.version, uuid(91), [uuid(2), uuid(1)], current), /Notes already pending or admitted/);
  assert.deepEqual(peer.get(binding, review.id), first);
  const second = peer.begin(binding, review.id, first.version, uuid(91), [uuid(2)], current);
  assert.equal(second.attempts.length, 2);
  assert.deepEqual(second.attempts[1].noteIds, [uuid(2)]);
});

for (const outcome of ['pending', 'admitted', 'unknown'] as const) {
  test(outcome + ' blocks resend, note deletion and note changes but permits new notes', t => {
    const {store, review} = seeded(t);
    const started = store.begin(binding, review.id, review.version, uuid(90), [uuid(1)], current);
    const locked = outcome === 'pending' ? started : store.outcome(binding, review.id, started.version, uuid(90), outcome, current);
    assert.throws(() => store.begin(binding, review.id, locked.version, uuid(91), [uuid(1)], current), /do not resend/);
    for (const notes of [[], [{...note(), comment: 'An edit'}], [{...note(), capture: {...capture(), targets: [{...capture().targets[0], label: 'Changed target'}]}}]]) {
      assert.throws(() => store.save(binding, review.id, locked.version, notes, current), /Keep notes/);
      assert.deepEqual(store.get(binding, review.id), locked);
    }
    const added = store.save(binding, review.id, locked.version, [note(), note(2)], current);
    assert.deepEqual(added.notes, [note(), note(2)]);
    assert.equal(added.attempts[0].outcome, outcome);
    if (outcome !== 'pending') {
      assert.throws(() => store.outcome(binding, review.id, added.version, uuid(90), 'rejected', current), /No pending handoff/);
      assert.deepEqual(store.get(binding, review.id), added);
    }
  });
}

test('rejection unlocks notes but requires a new explicit begin with a new request ID', t => {
  const {store, review} = seeded(t);
  const begun = store.begin(binding, review.id, review.version, uuid(90), [uuid(1)], current);
  const rejected = store.outcome(binding, review.id, begun.version, uuid(90), 'rejected', current);
  const edited = {...note(), comment: 'Revised after rejection.'};
  const saved = store.save(binding, review.id, rejected.version, [edited], current);
  assert.deepEqual(saved.attempts, [{id: uuid(90), noteIds: [uuid(1)], outcome: 'rejected'}]);
  assert.throws(() => store.begin(binding, review.id, saved.version, uuid(90), [uuid(1)], current), /Handoff already exists/);
  const retry = store.begin(binding, review.id, saved.version, uuid(91), [uuid(1)], current);
  assert.deepEqual(retry.attempts, [...saved.attempts, {id: uuid(91), noteIds: [uuid(1)], outcome: 'pending'}]);
  assert.deepEqual(retry.notes, [edited]);
});

test('invalid handoff inputs and outcome transitions leave persisted state unchanged', t => {
  const {store, review} = seeded(t);
  for (const [requestId, ids] of [['bad-id', [uuid(1)]], [uuid(90), []], [uuid(90), [uuid(1), uuid(1)]], [uuid(90), Array.from({length: 51}, (_, i) => uuid(i))]] as [string, string[]][]) {
    assert.throws(() => store.begin(binding, review.id, review.version, requestId, ids, current), /Invalid handoff/);
  }
  assert.throws(() => store.outcome(binding, review.id, review.version, uuid(90), 'admitted', current), /No pending handoff/);
  const pending = store.begin(binding, review.id, review.version, uuid(90), [uuid(1)], current);
  for (const outcome of ['pending', 'sent', ''] as Outcome[]) {
    assert.throws(() => store.outcome(binding, review.id, pending.version, uuid(90), outcome, current), /Invalid admission outcome/);
  }
  assert.deepEqual(store.get(binding, review.id), pending);
});

test('SQLite close and reopen retains exact artifact, notes, versions and every attempt outcome', t => {
  const {store, review, open, close} = seeded(t, [note(1), note(2), note(3), note(4)]);
  let saved = review;
  for (const [index, outcome] of (['pending', 'admitted', 'unknown', 'rejected'] as const).entries()) {
    saved = store.begin(binding, review.id, saved.version, uuid(90 + index), [uuid(index + 1)], current);
    if (outcome !== 'pending') saved = store.outcome(binding, review.id, saved.version, uuid(90 + index), outcome, current);
  }
  close(store);
  const reopened = open();
  assert.deepEqual(reopened.get(binding, review.id), saved);
  assert.deepEqual(reopened.publish(binding, 'Must not replace persisted title', html, hash, 'incarnation-one'), saved);
  assert.throws(() => reopened.begin(binding, review.id, saved.version, uuid(99), [uuid(3)], current), /do not resend/);
});

test('Capture validates finite rectangle bounds and exact target field limits', () => {
  assert.equal(validCapture(capture()), true);
  assert.equal(validCapture({v: 1, targets: [], region: rect(), png}), true);
  assert.equal(validRect({x: 32768, y: 32768, width: 32768, height: 32768}), true);
  for (const key of ['x', 'y', 'width', 'height']) {
    for (const value of [NaN, Infinity, -Infinity, -1, 32769, '1', null]) {
      assert.equal(validRect({...rect(), [key]: value}), false, key + '=' + String(value));
    }
  }
  assert.equal(validRect({...rect(), width: 0}), false);
  assert.equal(validRect({...rect(), height: 0}), false);
  assert.equal(validRect({...rect(), extra: 1}), false);
  const target = capture().targets[0];
  const maximum = {...target, path: 'x'.repeat(2048), label: 'x'.repeat(160), tag: 'x'.repeat(40), related: Array(16).fill('x'.repeat(256))};
  assert.equal(validCapture({v: 1, targets: Array(32).fill(maximum)}), true);
  for (const [key, value] of [['path', 'x'.repeat(2049)], ['label', 'x'.repeat(161)], ['tag', 'x'.repeat(41)], ['related', Array(17).fill('x')], ['related', ['x'.repeat(257)]], ['path', 'bad\u0000path'], ['label', 'bad\u001flabel'], ['related', ['bad\u0007text']], ['rect', {...rect(), x: Infinity}]]) {
    assert.equal(validCapture({v: 1, targets: [{...target, [key as string]: value}]}), false, String(key));
  }
});

const invalidCaptures: [string, unknown][] = [
  ['null', null], ['array', []], ['wrong version', {...capture(), v: 2}],
  ['unknown executable field', {...capture(), script: 'alert(1)'}],
  ['no targets or region', {v: 1, targets: []}], ['too many targets', {v: 1, targets: Array(33).fill(capture().targets[0])}],
  ['null target', {v: 1, targets: [null]}], ['target extra field', {v: 1, targets: [{...capture().targets[0], onclick: 'alert(1)'}]}],
  ['region without preview', {v: 1, targets: [], region: rect()}],
  ['preview without region', {...capture(), png}],
  ['zero region', {v: 1, targets: [], region: {...rect(), width: 0}, png}],
  ['nonfinite region', {v: 1, targets: [], region: {...rect(), y: NaN}, png}],
  ['SVG data URL', {v: 1, targets: [], region: rect(), png: 'data:image/svg+xml;base64,PHN2Zy8+'}],
  ['script URL', {v: 1, targets: [], region: rect(), png: 'javascript:alert(1)'}],
  ['base64 whitespace', {v: 1, targets: [], region: rect(), png: 'data:image/png;base64,AA AA'}],
  ['empty base64', {v: 1, targets: [], region: rect(), png: 'data:image/png;base64,'}],
  ['oversize preview', {v: 1, targets: [], region: rect(), png: 'data:image/png;base64,' + 'A'.repeat(1_400_000)}],
];
for (const [name, payload] of invalidCaptures) {
  test('invalid Capture is rejected without a store write: ' + name, t => {
    const {store, review} = seeded(t);
    assert.equal(validCapture(payload), false);
    assert.throws(() => store.save(binding, review.id, review.version, [{...note(), capture: payload as Capture}], current), /Invalid notes/);
    assert.deepEqual(store.get(binding, review.id), review);
  });
}

for (const [name, payload] of [
  ['sparse target array', {v: 1, targets: new Array(1)}],
  ['sparse related array', {v: 1, targets: [{...capture().targets[0], related: new Array(1)}]}],
  ['excess base64 padding', {v: 1, targets: [], region: rect(), png: 'data:image/png;base64,AAAA==='}],
  ['impossible base64 length', {v: 1, targets: [], region: rect(), png: 'data:image/png;base64,A'}],
] as [string, unknown][]) {
  test('hostile Capture must not pass validation: ' + name, () => {
    assert.equal(validCapture(payload), false);
  });
}

test('invalid notes reject duplicates, unbounded comments and oversized aggregate captures', t => {
  const {store, review} = seeded(t);
  const hugeCapture: Capture = {v: 1, targets: [], region: rect(), png: 'data:image/png;base64,' + Buffer.concat([Buffer.from(png.slice(22), 'base64'), Buffer.alloc(1_049_800)]).toString('base64')};
  assert.equal(validCapture(hugeCapture), true);
  const invalid = [
    [note(), note()], Array.from({length: 51}, (_, i) => note(i)),
    [{...note(), id: 'not-a-uuid'}], [{...note(), comment: ' \n'}],
    [{...note(), comment: 'x'.repeat(2001)}], [{...note(), comment: 'bad\u0000comment'}],
    [{...note(), unknown: true}],
    [1, 2, 3].map(i => ({...note(i), capture: hugeCapture})),
  ];
  for (const notes of invalid) {
    assert.equal(validNotes(notes), false);
    assert.throws(() => store.save(binding, review.id, review.version, notes, current), /Invalid notes/);
    assert.deepEqual(store.get(binding, review.id), review);
  }
  const maximum = Array.from({length: 50}, (_, i) => ({...note(i), comment: 'x'.repeat(2000)}));
  assert.equal(validNotes(maximum), true);
  assert.equal(store.save(binding, review.id, review.version, maximum, current).notes.length, 50);
});

test('a reset creates a separate review without erasing previous notes or locks',t=>{const {store,review}=seeded(t);const locked=store.begin(binding,review.id,review.version,uuid(90),[uuid(1)],current);const fresh=store.publish(binding,'After reset',html,hash,'incarnation-two');assert.notEqual(fresh.id,review.id);assert.deepEqual(fresh.notes,[]);assert.deepEqual(fresh.attempts,[]);assert.deepEqual(store.get(binding,review.id),locked);});
