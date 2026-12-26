import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const launchChrome = async (
  binary = process.env["CHROME_PATH"] ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "google-chrome"),
) => {
  const profile = await mkdtemp(join(tmpdir(), "effect-cdp-chrome-"));
  try {
    const child = spawn(
      binary,
      [
        "--headless",
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--disable-background-networking",
        "--no-first-run",
        "--no-default-browser-check",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    const exited = new Promise<string>((resolve) => {
      // Chrome helpers can still be writing the profile after the parent exits.
      child.once("close", (code, signal) =>
        resolve(`exited (${signal ?? code})`),
      );
      child.once("error", (error) => resolve(error.message));
    });
    const shutdown = async () => {
      const kill = setTimeout(() => child.kill("SIGKILL"), 2_000);
      try {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGTERM");
        await exited;
      } finally {
        clearTimeout(kill);
        child.stderr.destroy();
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    };
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= shutdown());

    try {
      let lastLine = "";
      const lines = createInterface({ input: child.stderr });
      const ready = new Promise<string>((resolve) => {
        lines.on("line", (line) => {
          lastLine = line;
          const url =
            /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/\S+)$/.exec(
              line,
            )?.[1];
          if (url !== undefined) resolve(url);
        });
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no DevTools endpoint: ${lastLine}`)),
            30_000,
          );
        });
        const webSocketDebuggerUrl = await Promise.race([
          ready,
          exited.then((reason) => {
            throw new Error(`${reason}: ${lastLine}`);
          }),
          deadline,
        ]);
        return { webSocketDebuggerUrl, close };
      } finally {
        clearTimeout(timer);
        // Keep draining stderr for the lifetime of the browser.
        lines.removeAllListeners("line");
      }
    } catch (error) {
      await close();
      throw new Error(
        `Chrome startup failed (${binary}); set CHROME_PATH to a Chrome executable`,
        { cause: error },
      );
    }
  } catch (error) {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
};
