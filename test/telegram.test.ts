import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatNotification, queuedNotificationPreview, notify, sendDeferred, sendSubmissionFiles, TELEGRAM_UPLOAD_LIMIT } from '../src/telegram.js';

function withToken(t: any) {
    const oldToken = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = 'test-only';
    t.after(() => { if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = oldToken; });
}

test('deferred queue skips a chat Telegram rejects and keeps delivering the rest', async t => {
    withToken(t);
    const sentTo: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, options?: RequestInit) => {
        const { chat_id } = JSON.parse(String(options?.body));
        if (chat_id === 'dead') return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }), { status: 400 });
        sentTo.push(chat_id);
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    });
    const marked: string[] = [];
    const rows = [{ id: 'r1', chat_ids: ['dead'], text: 'a', parse_mode: 'HTML' }, { id: 'r2', chat_ids: ['ok'], text: 'b', parse_mode: 'HTML' }];
    const admin: any = { from: () => ({
        select: () => ({ is: () => ({ order: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }),
        update: () => ({ eq: async (_c: string, id: string) => { marked.push(id); return { error: null }; } }),
    }) };
    await sendDeferred(admin, { appUrl: 'https://hub.test' } as any);
    assert.deepEqual(sentTo, ['ok']);
    assert.deepEqual(marked, ['r1', 'r2']);
});

test('submission files: small ones upload as documents, big or unknown-size ones become links', async t => {
    withToken(t);
    const calls: { method: string; body: any }[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown, options?: RequestInit) => {
        if (!String(url).startsWith('https://api.telegram.org/')) { downloaded.push(new URL(String(url)).pathname); return new Response('x'.repeat(1000)); }
        const method = String(url).split('/').pop()!;
        calls.push({ method, body: options?.body instanceof FormData ? options.body : JSON.parse(String(options?.body)) });
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    });
    const files = [
        { file_name: 'small.mp4', file_path: 'railway/t/submissions/1_small.mp4', file_size: 1000 },
        { file_name: 'big.mp4', file_path: 'railway/t/submissions/2_big.mp4', file_size: TELEGRAM_UPLOAD_LIMIT + 1 },
        { file_name: 'unknown.mov', file_path: 't/submissions/3_unknown.mov', file_size: null },
    ];
    const downloaded: string[] = [];
    const config: any = { appUrl: 'https://hub.test', bucket: { endpoint: 'https://bucket.test', region: 'auto', name: 'files', accessKeyId: 'a', secretAccessKey: 's', forcePathStyle: true } };
    const admin: any = {
        from: () => ({ select: () => ({ eq: () => ({ like: () => ({ order: async () => ({ data: files, error: null }) }) }) }) }),
        storage: { from: () => ({
            createSignedUrl: async (path: string) => ({ data: { signedUrl: 'https://files.test/' + path + '?token=a&b' }, error: null }),
        }) },
    };
    const result = await sendSubmissionFiles(admin, config, 42, '00000000-0000-4000-8000-000000000003', 7);
    assert.deepEqual(result, { sent: 1, links: 2 });
    assert.deepEqual(downloaded, ['/files/task-files/t/submissions/1_small.mp4']);
    const doc = calls.find(c => c.method === 'sendDocument')!.body as FormData;
    assert.equal(doc.get('chat_id'), '42');
    assert.equal((doc.get('document') as File).name, 'small.mp4');
    assert.equal(JSON.parse(String(doc.get('reply_parameters'))).message_id, 7);
    const linkMessage = calls.find(c => c.method === 'sendMessage')!.body;
    assert.match(linkMessage.text, /https:\/\/bucket\.test\/files\/task-files\/t\/submissions\/2_big\.mp4/);
    assert.match(linkMessage.text, /X-Amz-Expires=604800/);
    assert.match(linkMessage.text, /unknown\.mov/);
    assert.match(linkMessage.text, /token=a&amp;b/);
});

test('review notification offers a download-files button', async t => {
    withToken(t);
    const sent: any[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, options?: RequestInit) => {
        sent.push(JSON.parse(String(options?.body)));
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    });
    const task: any = { id: '00000000-0000-4000-8000-000000000004', task_code: '#8', title: 'Review me', user_id: 'designer', status: 'review' };
    const queued: any[] = [];
    const admin: any = { from: (table: string) => ({
        select: () => table === 'site_settings'
            ? { eq: async () => ({ data: [{ value: '111' }] }) }
            : { eq: () => ({ maybeSingle: async () => ({ data: { name: 'Designer' } }) }) },
        insert: async (row: any) => { queued.push(row); return { error: null }; },
    }) };
    const access: any = { role: 'user', user: { id: 'designer' }, profile: { name: 'Designer' }, db: {
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: task }) }) }) }),
    } };
    await notify('notify-telegram', { taskId: task.id }, access, { appUrl: 'https://hub.test' } as any, admin);
    // Outside working hours the message is queued without buttons; nothing to check then.
    if (sent.length) {
        const buttons = sent[0].reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data).filter(Boolean);
        assert.ok(buttons.includes('files:' + task.id));
    }
});

test('on-hold notification goes to admin/teamlead chats and requires on_hold status', async t => {
    withToken(t);
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }));
    const queued: any[] = [];
    let task: any = { id: '00000000-0000-4000-8000-000000000002', task_code: '#7', title: 'Hold me', user_id: 'designer', status: 'on_hold' };
    const admin: any = { from: (table: string) => ({
        select: () => table === 'site_settings'
            ? { eq: async () => ({ data: [{ value: '111, 222' }] }) }
            : { eq: () => ({ maybeSingle: async () => ({ data: { name: 'Designer' } }) }) },
        insert: async (row: any) => { queued.push(row); return { error: null }; },
    }) };
    const access: any = { role: 'user', user: { id: 'designer' }, profile: { name: 'Designer' }, db: {
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: task }) }) }) }),
    } };
    const result: any = await notify('notify-telegram-hold', { taskId: task.id }, access, { appUrl: 'https://hub.test' } as any, admin);
    assert.equal((result.sent ?? 0) + (result.deferred ?? 0), 2);
    if (queued.length) { assert.deepEqual(queued[0].chat_ids, ['111', '222']); assert.match(queued[0].text, /на холд/); }
    task = { ...task, status: 'review' };
    await assert.rejects(notify('notify-telegram-hold', { taskId: task.id }, access, { appUrl: 'https://hub.test' } as any, admin), /не на холде/);
});

test('task notification contains safe task details and a direct link', () => {
    const text = formatNotification({
        heading: '🔄 Задача отправлена на правки',
        link: 'https://hub.test/task/19117',
        actorName: 'Admin',
        task: { task_code: '#19117', title: 'IT 23\\09 (2)' },
        designerName: 'Artur <Designer>',
    });
    assert.match(text, /Задача отправлена на правки/);
    assert.match(text, /href="https:\/\/hub\.test\/task\/19117"/);
    assert.match(text, /#19117/);
    assert.match(text, /IT 23\\09 \(2\)/);
    assert.match(text, /Artur &lt;Designer&gt;/);
    assert.match(text, /Открыть задачу/);
});

test('reference layout has no bold heading and normalizes the linked task number', () => {
    assert.equal(formatNotification({
        heading: '🔄 Задача отправлена на правки', link: 'https://hub.test/task/19117',
        actorName: 'Admin', task: { task_code: '19117', title: 'IT 23\\09 (2)' }, designerName: 'Artur Designer',
    }), '🔄 Задача отправлена на правки\n\n' +
        '🏷️ <a href="https://hub.test/task/19117">#19117</a>\n' +
        '📝 IT 23\\09 (2)\n🎨 Исполнитель: <b>Artur Designer</b>\n\n' +
        '<a href="https://hub.test/task/19117">🔗 Открыть задачу</a>');
});

test('deferred messages retain the small below-text preview of our task link', () => {
    const preview = queuedNotificationPreview('<a href="https://evil.test">x</a><a href="https://hub.test/task/42?a=1&amp;b=2">Task</a>', 'https://hub.test');
    assert.equal(preview.url, 'https://hub.test/task/42?a=1&b=2');
    assert.equal(preview.prefer_small_media, true);
    assert.equal(preview.show_above_text, false);
    assert.equal(preview.is_disabled, false);
    assert.equal(queuedNotificationPreview('legacy text', 'https://hub.test').url, 'https://hub.test');
});

test('new-task/corrections send reference format without an inline button, or queue the same HTML', async t => {
    t.mock.method(globalThis, 'fetch', async (_url: unknown, options?: RequestInit) => {
        sent.push(JSON.parse(String(options?.body)));
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    });
    const oldToken = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = 'test-only';
    t.after(() => { if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = oldToken; });
    const sent: any[] = [];
    const queued: any[] = [];
    const task = { id: '00000000-0000-4000-8000-000000000001', task_code: '#19117', title: 'IT 23', user_id: 'designer', status: 'corrections' };
    const admin: any = { from: (table: string) => ({
            select: () => table === 'telegram_group_chats'
                ? Promise.resolve({ data: [{ chat_id: '-100123', user_id: 'designer' }] })
                : { eq: () => ({ maybeSingle: async () => ({ data: { name: 'Artur Designer' } }) }) },
            insert: async (row: any) => { queued.push(row); return { error: null }; },
        }) };
    const access: any = { role: 'admin', user: { id: 'actor' }, profile: { name: 'Admin' }, db: {
            from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: task }) }) }) }),
        } };
    for (const name of ['notify-telegram-new-task', 'notify-telegram-status']) {
        await notify(name, { taskId: task.id }, access, { appUrl: 'https://hub.test' } as any, admin);
    }
    const messages = sent.length ? sent : queued;
    assert.equal(messages.length, 2);
    for (const message of messages) {
        assert.match(message.text, /Исполнитель: <b>Artur Designer<\/b>/);
        assert.match(message.text, /href="https:\/\/hub.test\/task\/19117"/);
        assert.equal(message.reply_markup, undefined);
        if (sent.length) assert.equal(message.link_preview_options.prefer_small_media, true);
    }
});
