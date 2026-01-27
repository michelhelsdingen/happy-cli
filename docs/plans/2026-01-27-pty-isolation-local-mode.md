# PTY Isolation for Local Mode

**Goal:** Eliminate terminal state corruption when switching between remote and local modes by running Claude Code in an isolated PTY.

**Architecture:** Replace `stdio: 'inherit'` with node-pty. Happy-cli becomes a transparent proxy: forwarding keystrokes to the PTY and writing PTY output to stdout. fd3 thinking-state channel uses a Unix domain socket instead of a pipe fd.

**Tasks:**
1. Add node-pty dependency
2. Create PTY wrapper module (`src/claude/pty.ts`)
3. Create Unix socket server for fd3 (`src/claude/fd3Server.ts`)
4. Update `claude_local_launcher.cjs` to support Unix socket fd3
5. Rewrite `claudeLocal.ts` to use PTY
6. Simplify `claudeRemoteLauncher.ts` cleanup
7. Update tests
8. Manual integration test
