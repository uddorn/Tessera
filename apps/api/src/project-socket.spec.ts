import { ForbiddenException } from '@nestjs/common';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { AuthService } from './auth/auth.service.js';
import { ProjectEvents } from './modules/projects/application/project-events.js';
import { ProjectSocket } from './project-socket.js';

const origin = 'http://localhost:5173';
const projectId = randomUUID();
const other = randomUUID();
const events = new ProjectEvents();
const server = createServer();
const denied = new Set<string>();
const auth = {
  authenticate: vi.fn(async (token: string) => {
    if (token === 'invalid') throw new Error('invalid');
    return {
      id: token,
      expiresAt: Date.now() + (token === 'expired' ? -1 : 60000),
    };
  }),
  requireProject: vi.fn(async (project: string, id: string) => {
    if (denied.has(id) || project === other) throw new ForbiddenException();
    return 'VIEWER';
  }),
};
let gateway: ProjectSocket;
let url: string;

beforeEach(async () => {
  denied.clear();
  gateway = new ProjectSocket(auth as unknown as AuthService, events);
  gateway.attach(server, origin);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  url = 'ws://127.0.0.1:' + address.port + '/api/realtime';
});

afterEach(async () => {
  gateway.onModuleDestroy();
  server.close();
  await once(server, 'close');
});

function client(token: string, project = projectId) {
  const ws = new WebSocket(url, { origin });
  ws.once('open', () => ws.send(JSON.stringify({ token, projectId: project })));
  return ws;
}

function receive(ws: WebSocket) {
  return new Promise<string>((resolve) =>
    ws.once('message', (data: Buffer) => resolve(data.toString())),
  );
}

it('notifies both readers only after successful writes in their own project', async () => {
  const a = client('a');
  const b = client('b');
  expect(await Promise.all([receive(a), receive(b)])).toEqual([
    'ready',
    'ready',
  ]);
  auth.requireProject.mockClear();
  await events.afterCommit(other, Promise.resolve());
  await expect(
    events.afterCommit(projectId, Promise.reject(new Error('conflict'))),
  ).rejects.toThrow('conflict');
  expect(auth.requireProject).not.toHaveBeenCalled();
  const update = Promise.all([receive(a), receive(b)]);
  await events.afterCommit(projectId, Promise.resolve());
  expect(await update).toEqual(['changed', 'changed']);
  denied.add('b');
  const closed = once(b, 'close');
  const next = receive(a);
  await events.afterCommit(projectId, Promise.resolve());
  expect((await closed)[0]).toBe(4403);
  expect(await next).toBe('changed');
});

it.each([
  ['invalid', projectId, 4401],
  ['expired', projectId, 4401],
  ['a', other, 4403],
] as const)(
  'rejects unauthorized subscriptions for %s',
  async (token, project, code) => {
    expect((await once(client(token, project), 'close'))[0]).toBe(code);
  },
);

it('rejects other browser origins before upgrade', async () => {
  const ws = new WebSocket(url, { origin: 'https://example.org' });
  const [error] = (await once(ws, 'error')) as [Error];
  expect(error.message).toContain('403');
});
