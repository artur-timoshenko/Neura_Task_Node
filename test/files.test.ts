import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readConfig } from '../src/config.js';
import { runFunction } from '../src/functions.js';

const taskId = '00000000-0000-4000-8000-000000000001';
const filePath = `railway/${taskId}/submissions/1_a.mp4`;

// The frontend (taskFileStorage.ts, taskFileUrl.ts) depends on exactly these response shapes.
test('task files: upload grant, signed download and delete all go through the Railway Bucket', async t => {
  const bucketCalls: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url!;
    if (url.startsWith('/files')) { bucketCalls.push(req.method + ' ' + url.split('?')[0]); res.end(); return; }
    res.setHeader('Content-Type', 'application/json');
    if (url.startsWith('/rest/v1/tasks')) res.end(JSON.stringify([{ id: taskId, user_id: 'designer', buyer_id: 'buyer' }]));
    else if (url.startsWith('/rest/v1/task_attachments')) res.end(JSON.stringify([{ task_id: taskId, user_id: 'designer', file_name: 'a.mp4' }]));
    else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const config = readConfig({
    SUPABASE_URL: origin, SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', APP_URL: 'http://localhost:8080',
    BUCKET_ENDPOINT: origin, BUCKET_ACCESS_KEY_ID: 'access', BUCKET_SECRET_ACCESS_KEY: 'secret', BUCKET_NAME: 'files', BUCKET_URL_STYLE: 'path',
  });
  const as = (role: string, id: string): any => ({ role, user: { id } });
  const upload = { taskId, fileName: 'Still 001.png', fileSize: 1000, contentType: 'image/png' };

  const submission = await (await runFunction('create-task-upload', { ...upload, category: 'submission' }, as('user', 'designer'), config)).json();
  assert.match(submission.path, new RegExp(`^railway/${taskId}/submissions/.+Still 001\\.png$`));
  assert.ok(submission.uploadUrl.startsWith(origin));
  assert.equal(submission.fields['Content-Type'], 'image/png');

  // A buyer may attach files to the task but not submit work.
  const attachment = await (await runFunction('create-task-upload', { ...upload, category: 'attachment' }, as('buyer', 'buyer'), config)).json();
  assert.ok(!attachment.path.includes('/submissions/'));
  await assert.rejects(runFunction('create-task-upload', { ...upload, category: 'submission' }, as('buyer', 'buyer'), config), /исполнитель/);
  await assert.rejects(runFunction('create-task-upload', { ...upload, category: 'attachment' }, as('user', 'stranger'), config), /Нет доступа/);

  const signed = await (await runFunction('sign-task-file', { filePath, download: true }, as('user', 'designer'), config)).json();
  assert.match(signed.signedUrl, /X-Amz-Signature=/);
  await assert.rejects(runFunction('sign-task-file', { filePath }, as('user', 'stranger'), config), /Нет доступа/);

  assert.deepEqual(await (await runFunction('delete-task-file', { filePath, taskId }, as('user', 'designer'), config)).json(), { success: true });
  assert.ok(bucketCalls.includes(`DELETE /files/task-files/${taskId}/submissions/1_a.mp4`));
});
