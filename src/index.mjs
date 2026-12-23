import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { runCycle, runLoop } from './nightwatch.mjs';

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv.includes('--once')) {
    const result = await runCycle();
    console.log(JSON.stringify({ cycleId: result.cycleId, skipped: result.skipped || false, reportFile: result.reportFile || null }));
  } else {
    console.log('NightWatch monitoring loop started; interval is 30 minutes.');
    const controller = new AbortController();
    const shutdown = () => controller.abort();
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    try { await runLoop({ signal: controller.signal }); }
    finally {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
    }
  }
}
