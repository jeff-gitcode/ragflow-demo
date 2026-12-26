export function renderLiveTerminalPage(runId: string): string {
  const safeRunId = runId.replace(/[^A-Za-z0-9._-]/g, '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Live Evidence Terminal — ${safeRunId}</title>
<style>
  html, body { margin: 0; background: #0b1020; color: #dbe4ff; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.45; }
  body { padding: 64px 22px 18px; box-sizing: border-box; }
  .hdr { position: fixed; top: 0; left: 0; right: 0; z-index: 10; color: #7dd3fc; font-weight: 800; padding: 16px 22px; background: #0b1020; border-bottom: 1px solid #1e293b; font-size: 14px; }
  #out { white-space: pre-wrap; word-break: break-word; }
  .cursor { display: inline-block; width: 8px; height: 15px; margin-left: 1px; background: #dbe4ff; vertical-align: -2px; animation: blink 1s steps(2, start) infinite; }
  @keyframes blink { to { visibility: hidden; } }
</style>
</head>
<body>
  <div class="hdr"><span id="spin">|</span> live evidence terminal · run ${safeRunId} · real commands executing in this run · elapsed <span id="clock">0.0s</span></div>
  <div id="out"><span class="cursor"></span></div>
  <script>
    (function () {
      const start = performance.now();
      const clock = document.getElementById('clock');
      const spin = document.getElementById('spin');
      const frames = ['|', '/', '-', '\\\\'];
      let tick = 0;
      setInterval(function () {
        if (clock) clock.textContent = ((performance.now() - start) / 1000).toFixed(1) + 's';
        if (spin) spin.textContent = frames[tick++ % frames.length];
      }, 100);
    })();
  </script>
</body>
</html>`;
}
