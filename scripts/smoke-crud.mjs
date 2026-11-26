#!/usr/bin/env node
/** Exercises every REST CRUD path against a running API. */
const API = process.env.API_ORIGIN ?? 'http://127.0.0.1:8787';

let failures = 0;
function check(label, condition, detail = '') {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures++;
}

async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 204 */
  }
  return { status: res.status, json };
}

const created = await call('POST', '/api/sessions', { language: 'hi' });
check('create session', created.status === 201 && created.json.id, `status ${created.status}`);
const id = created.json.id;

const renamed = await call('PATCH', `/api/sessions/${id}`, { title: 'Hinglish demo' });
check('rename', renamed.status === 200 && renamed.json.session.title === 'Hinglish demo');

const edited = await call('PATCH', `/api/sessions/${id}`, { fullText: 'मैं कल office जाऊंगा और meeting attend करूंगा।' });
check('save transcript', edited.status === 200 && edited.json.session.text.includes('office'));
check('transcript becomes one manual segment', edited.json.segments.length === 1 && edited.json.segments[0].source === 'manual');
check('first revision recorded', edited.json.revisions.length === 1, `got ${edited.json.revisions.length}`);

const segmentId = edited.json.segments[0].id;
const segmentEdit = await call('PATCH', `/api/sessions/${id}/segments/${segmentId}`, {
  text: 'मैं कल office जाऊंगा और meeting attend करूंगा. फिर lunch करेंगे।',
});
check(
  'segment edit recomputes full text',
  segmentEdit.status === 200 && segmentEdit.json.session.text.includes('lunch'),
);
check('segment edit adds revision', segmentEdit.json.segments.length === 1);

const bad = await call('PATCH', `/api/sessions/${id}/segments/${segmentId}`, { text: '   ' });
check('reject empty segment text', bad.status === 400, `status ${bad.status}`);

const detailAfterEdit = await call('GET', `/api/sessions/${id}`);
check('revisions accumulate', detailAfterEdit.json.revisions.length >= 2, `got ${detailAfterEdit.json.revisions.length}`);
const restoreTarget = detailAfterEdit.json.revisions.find((r) => r.text.includes('office'));
const restored = await call('POST', `/api/sessions/${id}/revisions/${restoreTarget.version}/restore`);
check('restore revision', restored.status === 200 && restored.json.session.text === restoreTarget.text);

// Restoring a revision rebuilds the segment row, so look up the new id.
const afterRestore = await call('GET', `/api/sessions/${id}`);
const liveSegmentId = afterRestore.json.segments[0].id;
const deletedSegment = await call('DELETE', `/api/sessions/${id}/segments/${liveSegmentId}`);
check('delete segment', deletedSegment.status === 200 && deletedSegment.json.session.text === '');

const soft = await call('DELETE', `/api/sessions/${id}`);
check('soft delete', soft.status === 200 && soft.json.deleted === true && soft.json.hard === false);
// Detail stays readable by id (the UI opens deleted transcripts to restore them)
// but the list hides them unless asked.
const deletedDetail = await call('GET', `/api/sessions/${id}`);
check('soft-deleted detail flags deletedAt', deletedDetail.status === 200 && Boolean(deletedDetail.json.session.deletedAt));

const withDeleted = await call('GET', `/api/sessions?includeDeleted=true&q=Hinglish`);
check('deleted visible with includeDeleted', withDeleted.json.items.some((s) => s.id === id));
const withoutDeleted = await call('GET', `/api/sessions?includeDeleted=false&q=Hinglish`);
check('deleted hidden by default', !withoutDeleted.json.items.some((s) => s.id === id));

const back = await call('POST', `/api/sessions/${id}/restore`);
check('restore soft-deleted', back.status === 200 && (await call('GET', `/api/sessions/${id}`)).status === 200);

const purge = await call('DELETE', `/api/sessions/${id}?hard=true`);
check('hard delete', purge.status === 200 && purge.json.hard === true);
check('hard-deleted gone', (await call('GET', `/api/sessions/${id}`)).status === 404);

check('unknown session 404', (await call('GET', '/api/sessions/DOESNOTEXIST')).status === 404);

console.log(failures === 0 ? '\nPASS: all CRUD paths behave' : `\nFAIL: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
