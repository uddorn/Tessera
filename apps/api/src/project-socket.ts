import {
  ForbiddenException,
  Injectable,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { Server } from 'node:http';
import { resourceIdSchema } from '@tessera/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { AuthService } from './auth/auth.service.js';
import { ProjectEvents } from './modules/projects/application/project-events.js';

const subscribe = z.strictObject({
  projectId: resourceIdSchema,
  token: z.string().min(1),
});

@Injectable()
export class ProjectSocket implements OnModuleDestroy {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16384,
    perMessageDeflate: false,
  });
  private detach?: () => void;

  constructor(
    private readonly auth: AuthService,
    private readonly events: ProjectEvents,
  ) {}

  attach(server: Server, origin: string) {
    const upgrade = (
      req: import('node:http').IncomingMessage,
      socket: import('node:stream').Duplex,
      head: Buffer,
    ) => {
      if (req.url !== '/api/realtime' || req.headers.origin !== origin) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.connect(ws));
    };
    server.on('upgrade', upgrade);
    this.detach = () => server.off('upgrade', upgrade);
  }

  onModuleDestroy() {
    this.detach?.();
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }

  private connect(ws: WebSocket) {
    const deadline = setTimeout(() => ws.close(4401), 10000);
    ws.once('close', () => clearTimeout(deadline));
    ws.on('error', () => ws.terminate());
    ws.once('message', (frame, binary) => {
      ws.on('message', () => ws.close(1008));
      if (binary || !Buffer.isBuffer(frame)) return ws.close(1003);
      void this.subscribe(ws, frame.toString(), deadline).catch(
        (error: unknown) => {
          ws.close(error instanceof ForbiddenException ? 4403 : 4401);
        },
      );
    });
  }

  private async subscribe(
    ws: WebSocket,
    frame: string,
    deadline: NodeJS.Timeout,
  ) {
    const { projectId, token } = subscribe.parse(JSON.parse(frame));
    const { id, expiresAt } = await this.auth.authenticate(token);
    await this.auth.requireProject(projectId, id, 'read');
    if (ws.readyState !== WebSocket.OPEN) return;
    clearTimeout(deadline);
    if (expiresAt <= Date.now()) return ws.close(4401);
    const expiry = setTimeout(
      () => ws.close(4401),
      Math.min(expiresAt - Date.now(), 2147483647),
    );
    let alive = true;
    ws.on('pong', () => {
      alive = true;
    });
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 25000);
    const subscription = this.events.changes.subscribe((changed) => {
      if (changed !== projectId || ws.readyState !== WebSocket.OPEN) return;
      void this.auth
        .requireProject(projectId, id, 'read')
        .then(() => {
          if (ws.readyState === WebSocket.OPEN && Date.now() < expiresAt)
            ws.send('changed');
        })
        .catch((error: unknown) =>
          ws.close(error instanceof ForbiddenException ? 4403 : 1011),
        );
    });
    ws.once('close', () => {
      subscription.unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(expiry);
    });
    ws.send('ready');
  }
}
