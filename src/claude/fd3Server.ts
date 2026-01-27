import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { logger } from "@/ui/logger";

interface Fd3ServerOptions {
    onLine: (line: string) => void;
}

interface Fd3Server {
    socketPath: string;
    close: () => Promise<void>;
}

/**
 * Creates a Unix domain socket server that replaces fd3 pipe communication.
 * PTY doesn't support extra file descriptors, so we use a socket instead.
 * The child process connects via the HAPPY_FD3_SOCKET environment variable.
 */
export async function createFd3Server(opts: Fd3ServerOptions): Promise<Fd3Server> {
    const socketPath = join(tmpdir(), `happy-fd3-${randomUUID()}.sock`);
    const connections: Socket[] = [];

    const server: Server = createServer((socket) => {
        connections.push(socket);
        let buffer = '';

        socket.on('data', (data) => {
            buffer += data.toString();
            const lines = buffer.split('\n');
            // Keep the last incomplete line in the buffer
            buffer = lines.pop() || '';
            for (const line of lines) {
                if (line.trim()) {
                    opts.onLine(line);
                }
            }
        });

        socket.on('error', (err) => {
            logger.debug(`[fd3Server] Socket error: ${err.message}`);
        });

        socket.on('close', () => {
            const idx = connections.indexOf(socket);
            if (idx !== -1) connections.splice(idx, 1);
        });
    });

    await new Promise<void>((resolve, reject) => {
        server.on('error', reject);
        server.listen(socketPath, () => {
            logger.debug(`[fd3Server] Listening on ${socketPath}`);
            resolve();
        });
    });

    return {
        socketPath,
        close: async () => {
            for (const conn of connections) {
                conn.destroy();
            }
            connections.length = 0;
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
            });
            try {
                unlinkSync(socketPath);
            } catch {
                // Socket file may already be cleaned up
            }
            logger.debug('[fd3Server] Closed');
        },
    };
}
