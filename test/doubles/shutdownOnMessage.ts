// Preloaded (node --import) into a server a test starts with an IPC channel: the message "shutdown" runs the server's SIGTERM
// handler. Windows cannot deliver SIGTERM to another process (child.kill ends it at once), so this is the only way a test can see
// the server's own shutdown.
process.on("message", (message) => {
    if (message === "shutdown") {
        process.emit("SIGTERM", "SIGTERM");
    }
});
