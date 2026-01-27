const fs = require('fs');
const net = require('net');

// Disable autoupdater (never works really)
process.env.DISABLE_AUTOUPDATER = '1';

// Set up fd3 communication channel
// Two modes:
// 1. Unix socket (PTY mode): HAPPY_FD3_SOCKET env var points to socket path
// 2. File descriptor (legacy inherit mode): Write to fd 3 directly
let fd3Socket = null;
let fd3Ready = false;
let fd3Buffer = [];

if (process.env.HAPPY_FD3_SOCKET) {
    fd3Socket = net.connect(process.env.HAPPY_FD3_SOCKET, () => {
        fd3Ready = true;
        for (const msg of fd3Buffer) {
            fd3Socket.write(msg);
        }
        fd3Buffer = [];
    });
    fd3Socket.on('error', () => {
        fd3Socket = null;
    });
}

// Helper to write JSON messages to fd3 channel
function writeMessage(message) {
    const data = JSON.stringify(message) + '\n';
    try {
        if (fd3Socket) {
            if (fd3Ready) {
                fd3Socket.write(data);
            } else {
                fd3Buffer.push(data);
            }
        } else {
            fs.writeSync(3, data);
        }
    } catch (err) {
        // fd3 not available, ignore
    }
}

// Intercept fetch to track thinking state
const originalFetch = global.fetch;
let fetchCounter = 0;

global.fetch = function(...args) {
    const id = ++fetchCounter;
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
    const method = args[1]?.method || 'GET';
    
    // Parse URL for privacy
    let hostname = '';
    let path = '';
    try {
        const urlObj = new URL(url, 'http://localhost');
        hostname = urlObj.hostname;
        path = urlObj.pathname;
    } catch (e) {
        // If URL parsing fails, use defaults
        hostname = 'unknown';
        path = url;
    }
    
    // Send fetch start event
    writeMessage({
        type: 'fetch-start',
        id,
        hostname,
        path,
        method,
        timestamp: Date.now()
    });

    // Execute the original fetch immediately
    const fetchPromise = originalFetch(...args);
    
    // Attach handlers to send fetch end event
    const sendEnd = () => {
        writeMessage({
            type: 'fetch-end',
            id,
            timestamp: Date.now()
        });
    };
    
    // Send end event on both success and failure
    fetchPromise.then(sendEnd, sendEnd);
    
    // Return the original promise unchanged
    return fetchPromise;
};

// Preserve fetch properties
Object.defineProperty(global.fetch, 'name', { value: 'fetch' });
Object.defineProperty(global.fetch, 'length', { value: originalFetch.length });

// Import global Claude Code CLI
const { getClaudeCliPath, runClaudeCli } = require('./claude_version_utils.cjs');

runClaudeCli(getClaudeCliPath());