import { login } from './auth/login';
import { loadConfig } from './config';

try {
  await login(loadConfig(), { force: process.argv.includes('--force') });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
