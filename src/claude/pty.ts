import * as pty from "node-pty";
import { logger } from "@/ui/logger";

interface SpawnClaudeInPtyOptions {
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string | undefined>;
    onData: (data: string) => void;
    onExit: (code: number | undefined, signal: number | undefined) => void;
    signal: AbortSignal;
}

interface PtyHandle {
    write: (data: string) => void;
    resize: (cols: number, rows: number) => void;
    kill: () => void;
}

export function spawnClaudeInPty(opts: SpawnClaudeInPtyOptions): PtyHandle {
    const cols = process.stdout.columns || 80;
    const rows = process.stdout.rows || 24;

    logger.debug(`[PTY] Spawning: ${opts.command} ${opts.args.join(' ').substring(0, 200)}`);
    logger.debug(`[PTY] Terminal size: ${cols}x${rows}`);

    const ptyProcess = pty.spawn(opts.command, opts.args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: opts.cwd,
        env: opts.env as Record<string, string>,
    });

    ptyProcess.onData(opts.onData);

    ptyProcess.onExit(({ exitCode, signal }) => {
        logger.debug(`[PTY] Process exited: code=${exitCode} signal=${signal}`);
        opts.onExit(exitCode, signal);
    });

    // Handle abort signal
    if (opts.signal.aborted) {
        ptyProcess.kill();
    } else {
        const onAbort = () => {
            logger.debug('[PTY] Abort signal received, killing process');
            ptyProcess.kill();
        };
        opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    return {
        write: (data: string) => {
            try {
                ptyProcess.write(data);
            } catch (e) {
                // Process may have already exited
            }
        },
        resize: (cols: number, rows: number) => {
            try {
                ptyProcess.resize(cols, rows);
            } catch (e) {
                // Process may have already exited
            }
        },
        kill: () => {
            try {
                ptyProcess.kill();
            } catch (e) {
                // Already dead
            }
        },
    };
}
