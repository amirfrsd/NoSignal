import { loadConfig } from './config.ts';
import { createApp } from './server.ts';

try {
  const config = loadConfig();
  const app = createApp(config);
  await app.listen();
  console.log(`NoSignal is running. Panel: ${config.publicUrl.origin}`);
  if (app.auth.setupCode) {
    console.log(`\n  First time here? Open the panel and enter this setup code:\n\n      ${app.auth.setupCode}\n`);
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      await app.close();
      process.exit(0);
    });
  }
} catch (error) {
  console.error(`NoSignal could not start: ${(error as Error).message}`);
  process.exit(1);
}
