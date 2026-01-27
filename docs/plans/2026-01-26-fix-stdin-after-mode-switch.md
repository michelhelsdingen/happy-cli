# Fix stdin/typing after remote-to-local mode switch

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Eliminate the dual cursor / broken typing issue that occurs when switching from remote mode back to local mode.

**Architecture:** Two-pronged fix (belt-and-suspenders). First, force-reset Node's internal `ReadableState` on `process.stdin` after Ink unmounts in `claudeRemoteLauncher`, so the parent process truly stops competing for bytes on fd 0. Second, open a fresh `/dev/tty` file descriptor in `claudeLocal` and pass it as the child's stdin instead of using `'inherit'`, giving the child a completely independent input stream.

**Tech Stack:** Node.js `fs.openSync`/`closeSync`, internal `_readableState` API, `/dev/tty`

---

## Background

When switching from remote mode (Ink UI with raw stdin) to local mode (child process), the parent's `process.stdin` retains internal Node.js `ReadableState` flags (`reading=true`) even after `removeAllListeners()` + `pause()`. This causes the parent to steal keystrokes from the child process that shares fd 0 via `stdio: 'inherit'`. The result: dual cursors, garbled input, or inability to type.

---

### Task 1: Reset internal stdin state in claudeRemoteLauncher cleanup

**Files:**
- Modify: `src/claude/claudeRemoteLauncher.ts:439-461` (finally block)

**Step 1: Update the finally block cleanup**

Replace lines 444-456 with:

```typescript
        // Reset Terminal - CRITICAL: fully detach parent from stdin before local mode
        // can spawn child process.
        //
        // removeAllListeners() + pause() are not enough: Node's internal
        // ReadableState keeps `reading=true` after Ink's usage, causing the parent
        // to race with any child that inherits fd 0.
        //
        // Order matters:
        // 1. Remove all listeners (prevents Ink callbacks firing during cleanup)
        // 2. Disable raw mode (restores normal terminal line discipline)
        // 3. Pause the stream (stops Node from scheduling reads)
        // 4. Force-reset internal reading state (the actual fix for the byte-stealing bug)
        // 5. Unmount Ink (restores cursor, releases terminal)
        process.stdin.removeAllListeners();
        if (process.stdin.isTTY) {
            try { process.stdin.setRawMode(false); } catch {}
        }
        process.stdin.pause();

        // Force-reset Node's internal ReadableState.
        // pause() sets state.flowing = false but does NOT reset state.reading.
        // When reading=true, Node's internal machinery continues to issue read()
        // calls on the underlying fd, stealing bytes from any child that inherits it.
        const rs = (process.stdin as any)._readableState;
        if (rs) {
            rs.reading = false;
        }

        if (inkInstance) {
            inkInstance.unmount();
            inkInstance = null;
        }
        messageBuffer.clear();
```

**Step 2: Build and verify no type errors**

Run: `cd /Users/michelhelsdingen/Documents/happy/happy-cli && npm run build`
Expected: Clean build, no errors.

**Step 3: Commit**

```bash
git add src/claude/claudeRemoteLauncher.ts
git commit -m "fix: force-reset stdin ReadableState after remote mode cleanup"
```

---

### Task 2: Use fresh /dev/tty fd for child stdin in claudeLocal

**Files:**
- Modify: `src/claude/claudeLocal.ts:1-6` (imports)
- Modify: `src/claude/claudeLocal.ts:165-239` (spawn block)
- Modify: `src/claude/claudeLocal.ts:322-329` (finally block)

**Step 1: Add openSync/closeSync import**

At line 1, the existing imports start with `import { spawn } from "node:child_process"`. Add `openSync, closeSync` to the `node:fs` import at line 5:

Change:
```typescript
import { mkdirSync, existsSync } from "node:fs";
```
To:
```typescript
import { mkdirSync, existsSync, openSync, closeSync } from "node:fs";
```

**Step 2: Open /dev/tty and pass as child stdin**

Replace lines 166-173 (the stdin cleanup + try block opening) with:

```typescript
    // Open a fresh /dev/tty file descriptor for the child's stdin.
    // This completely decouples the child's terminal input from the parent's
    // process.stdin, which may retain stale Node.js ReadableState from
    // Ink's raw mode usage in remote mode. With a fresh fd, the child gets
    // a clean TTY that no Node.js stream machinery is interfering with.
    const ttyFd = openSync('/dev/tty', 'r');
    try {
```

Remove lines 167-173 (the old stdin pause/removeAllListeners comments and calls) - they are no longer needed since the child won't use fd 0.

**Step 3: Update spawn stdio to use ttyFd**

Change line 234-235:
```typescript
            const child = spawn('node', [claudeCliPath, ...args], {
                stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
```
To:
```typescript
            const child = spawn('node', [claudeCliPath, ...args], {
                stdio: [ttyFd, 'inherit', 'inherit', 'pipe'],
```

**Step 4: Update finally block to close ttyFd**

Change lines 322-329:
```typescript
    } finally {
        process.stdin.resume();
        if (stopThinkingTimeout) {
            clearTimeout(stopThinkingTimeout);
            stopThinkingTimeout = null;
        }
        updateThinking(false);
    }
```
To:
```typescript
    } finally {
        try { closeSync(ttyFd); } catch {}
        if (stopThinkingTimeout) {
            clearTimeout(stopThinkingTimeout);
            stopThinkingTimeout = null;
        }
        updateThinking(false);
    }
```

Note: `process.stdin.resume()` is removed because we no longer pause process.stdin (the child uses its own fd). The parent's stdin state is managed entirely by the remote launcher.

**Step 5: Build and verify no type errors**

Run: `cd /Users/michelhelsdingen/Documents/happy/happy-cli && npm run build`
Expected: Clean build, no errors.

**Step 6: Commit**

```bash
git add src/claude/claudeLocal.ts
git commit -m "fix: use fresh /dev/tty fd for child stdin instead of inherit"
```

---

### Task 3: Update existing test to match new spawn stdio

**Files:**
- Modify: `src/claude/claudeLocal.test.ts`

**Step 1: Mock openSync and closeSync**

The existing `node:fs` mock at line 32-35 needs `openSync` and `closeSync`:

Change:
```typescript
vi.mock('node:fs', () => ({
    mkdirSync: vi.fn(),
    existsSync: vi.fn(() => true)
}));
```
To:
```typescript
vi.mock('node:fs', () => ({
    mkdirSync: vi.fn(),
    existsSync: vi.fn(() => true),
    openSync: vi.fn(() => 99),  // Return fake fd
    closeSync: vi.fn()
}));
```

**Step 2: Run tests to verify they pass**

Run: `cd /Users/michelhelsdingen/Documents/happy/happy-cli && npx vitest run src/claude/claudeLocal.test.ts`
Expected: All 8 tests pass.

**Step 3: Add test verifying ttyFd is used in stdio**

Add after the last `it()` block (before the closing `});`):

```typescript
    it('should use fresh /dev/tty fd for child stdin instead of inherit', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: []
        });

        // Verify spawn was called with ttyFd (99) as stdin instead of 'inherit'
        const spawnOpts = mockSpawn.mock.calls[0][2]; // third arg = options
        expect(spawnOpts.stdio[0]).toBe(99);
        expect(spawnOpts.stdio[1]).toBe('inherit');
        expect(spawnOpts.stdio[2]).toBe('inherit');
    });
```

**Step 4: Run tests**

Run: `cd /Users/michelhelsdingen/Documents/happy/happy-cli && npx vitest run src/claude/claudeLocal.test.ts`
Expected: All 9 tests pass.

**Step 5: Commit**

```bash
git add src/claude/claudeLocal.test.ts
git commit -m "test: verify child process uses fresh /dev/tty fd for stdin"
```

---

### Task 4: Build, manual test, and verify fix

**Files:** None (manual testing)

**Step 1: Full build**

Run: `cd /Users/michelhelsdingen/Documents/happy/happy-cli && npm run build`
Expected: Clean build.

**Step 2: Manual test**

1. Start happy in remote mode
2. Type a message, let Claude respond
3. Switch to local mode (double space or via app)
4. Verify: typing works normally, no dual cursor, no garbled input
5. Switch back to remote mode
6. Verify: remote mode still works, Ink UI renders correctly
7. Switch to local again
8. Verify: still works on second round-trip

**Step 3: Final commit (if needed)**

If any adjustments were needed during manual testing, commit them.
