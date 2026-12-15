import { createApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig(process.env);
const app = await createApp({ databaseUrl: config.databaseUrl });
app.enableShutdownHooks();
await app.listen(config.port, '0.0.0.0');
