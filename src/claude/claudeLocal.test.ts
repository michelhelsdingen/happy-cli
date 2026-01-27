import { describe, it, expect, vi, beforeEach } from 'vitest';
import { claudeLocal } from './claudeLocal';

// Use vi.hoisted to ensure mock functions are available when vi.mock factory runs
const { mockSpawnClaudeInPty, mockClaudeFindLastSession, mockCreateFd3Server } = vi.hoisted(() => ({
    mockSpawnClaudeInPty: vi.fn(),
    mockClaudeFindLastSession: vi.fn(),
    mockCreateFd3Server: vi.fn()
}));

vi.mock('./pty', () => ({
    spawnClaudeInPty: mockSpawnClaudeInPty
}));

vi.mock('./fd3Server', () => ({
    createFd3Server: mockCreateFd3Server
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn()
    }
}));

vi.mock('./utils/claudeFindLastSession', () => ({
    claudeFindLastSession: mockClaudeFindLastSession
}));

vi.mock('./utils/path', () => ({
    getProjectPath: vi.fn((path: string) => path)
}));

vi.mock('./utils/systemPrompt', () => ({
    systemPrompt: 'test-system-prompt'
}));

vi.mock('node:fs', () => ({
    mkdirSync: vi.fn(),
    existsSync: vi.fn(() => true)
}));

vi.mock('./utils/claudeCheckSession', () => ({
    claudeCheckSession: vi.fn(() => true) // Always return true (session exists)
}));

describe('claudeLocal --continue handling', () => {
    let onSessionFound: any;

    beforeEach(() => {
        // Mock fd3 server
        mockCreateFd3Server.mockResolvedValue({
            socketPath: '/tmp/test-fd3.sock',
            close: vi.fn(async () => {}),
        });

        // Mock PTY spawn - immediately trigger exit
        mockSpawnClaudeInPty.mockImplementation((opts: any) => {
            // Schedule exit callback on next tick
            process.nextTick(() => opts.onExit(0));
            return {
                write: vi.fn(),
                resize: vi.fn(),
                kill: vi.fn(),
                pid: 12345,
            };
        });

        onSessionFound = vi.fn();

        // Reset mocks
        vi.clearAllMocks();
    });

    it('should convert --continue to --resume with last session ID', async () => {
        // Mock claudeFindLastSession to return a session ID
        mockClaudeFindLastSession.mockReturnValue('123e4567-e89b-12d3-a456-426614174000');

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--continue'] // User wants to continue last session
        });

        // Verify PTY spawn was called
        expect(mockSpawnClaudeInPty).toHaveBeenCalled();

        // Get the args passed to PTY spawn
        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;

        // Should NOT contain --continue (converted to --resume)
        expect(spawnArgs).not.toContain('--continue');

        // Should NOT contain --session-id (no conflict)
        expect(spawnArgs).not.toContain('--session-id');

        // Should contain --resume with the found session ID
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('123e4567-e89b-12d3-a456-426614174000');

        // Should notify about the session
        expect(onSessionFound).toHaveBeenCalledWith('123e4567-e89b-12d3-a456-426614174000');
    });

    it('should create new session when --continue but no sessions exist', async () => {
        // Mock claudeFindLastSession to return null (no sessions)
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--continue']
        });

        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;

        // Should contain --session-id for new session
        expect(spawnArgs).toContain('--session-id');

        // Should not contain --resume or --continue
        expect(spawnArgs).not.toContain('--resume');
        expect(spawnArgs).not.toContain('--continue');
    });

    it('should add --session-id for normal new sessions without --continue', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [] // No session flags - new session
        });

        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;
        expect(spawnArgs).toContain('--session-id');
        expect(spawnArgs).not.toContain('--continue');
        expect(spawnArgs).not.toContain('--resume');
    });

    it('should handle --resume with specific session ID without conflict', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: 'existing-session-123',
            path: '/tmp',
            onSessionFound,
            claudeArgs: [] // No --continue
        });

        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('existing-session-123');
        expect(spawnArgs).not.toContain('--session-id');
    });

    it('should remove --continue from claudeArgs after conversion', async () => {
        mockClaudeFindLastSession.mockReturnValue('session-456');

        const claudeArgs = ['--continue', '--other-flag'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        // Verify PTY spawn was called without --continue (it gets converted to --resume)
        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;
        expect(spawnArgs).not.toContain('--continue');
        expect(spawnArgs).toContain('--other-flag');
    });

    it('should pass --resume to Claude when no session ID provided', async () => {
        const claudeArgs = ['--resume'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        // --resume should still be in spawn args (NOT extracted)
        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;
        expect(spawnArgs).toContain('--resume');
        // Should NOT have auto-found session ID
        expect(spawnArgs).not.toContain('--session-id');
    });

    it('should extract and use --resume <id> when session ID is provided', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);
        const claudeArgs = ['--resume', 'abc-123-def'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        // Should use provided ID in spawn args
        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('abc-123-def');
        // Should NOT add --session-id (resume takes precedence)
        expect(spawnArgs).not.toContain('--session-id');
        // Should notify about the session being resumed
        expect(onSessionFound).toHaveBeenCalledWith('abc-123-def');
    });

    it('should handle -r short flag same as --resume', async () => {
        const claudeArgs = ['-r'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        const spawnArgs = spawnOpts.args;
        expect(spawnArgs).toContain('-r');
    });

    it('should pass HAPPY_FD3_SOCKET env var to PTY process', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: []
        });

        const spawnOpts = mockSpawnClaudeInPty.mock.calls[0][0];
        expect(spawnOpts.env.HAPPY_FD3_SOCKET).toBe('/tmp/test-fd3.sock');
    });
});
