import type { AppConfig } from '../config';
import { ConsoleLogger } from '../logger';
import { initAccountContext } from './account';
import { FileSessionCredentials } from './session';

export type LoginOptions = {
  force?: boolean;
};

/**
 * Signs in via Proton's web sign-in flow and stores the session on disk.
 *
 * The web flow works with 2FA, passkeys and hardware keys because the browser
 * completes the authentication.
 */
export async function login(config: AppConfig, options: LoginOptions = {}): Promise<void> {
  const logger = new ConsoleLogger(config.logLevel);
  const credentials = new FileSessionCredentials(config.sessionPath, logger);
  await credentials.load();

  if (credentials.isLoggedIn() && !options.force) {
    logger.info(`Already signed in as ${credentials.uid}. Use --force to sign in again.`);
    return;
  }

  const { auth } = await initAccountContext(config, credentials, logger);

  await auth.authViaWeb((signInUrl) => {
    console.log('');
    console.log('Open this URL to sign in (it can also be opened on another device):');
    console.log('');
    console.log(`  ${signInUrl}`);
    console.log('');
    console.log('Waiting for authentication to complete...');
  });

  console.log('');
  console.log(`Signed in as ${credentials.uid}. Session saved to ${config.sessionPath}.`);
}
