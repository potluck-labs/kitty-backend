export interface Config {
  port: number;
  databaseUrl: string;
}

/** Reads the backend's settings from the environment, and fails at startup if one is wrong. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl === '') {
    throw new Error('DATABASE_URL is not set.');
  }
  const port = Number(env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT is not a port number: ${env.PORT ?? ''}`);
  }
  return { port, databaseUrl };
}
