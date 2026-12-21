import { FileSessionCredentials } from '../auth/session';
import { loadConfig } from '../config';
import { createDriveContext } from '../drive/client';
import { ConsoleLogger } from '../logger';

const config = loadConfig();
const logger = new ConsoleLogger(config.logLevel);
const credentials = new FileSessionCredentials(config.sessionPath, logger);
await credentials.load();

if (!credentials.isLoggedIn()) {
  throw new Error(`No Proton session at ${config.sessionPath}. Run "bun run login" first.`);
}

const context = await createDriveContext(config, credentials, logger);
const root = await context.client.getMyFilesRootFolder();

console.log(`MyFiles root: ${root.uid}`);

let count = 0;
for await (const child of context.client.iterateFolderChildren(root.uid)) {
  count += 1;
  const name = child.name.ok ? child.name.value : `<undecryptable: ${String(child.name.error)}>`;
  console.log(`- ${child.type} ${name} (${child.uid})`);
  if (count >= 20) {
    console.log('...');
    break;
  }
}

console.log(`Listed ${count} entries.`);
context.entitiesCache.close();
