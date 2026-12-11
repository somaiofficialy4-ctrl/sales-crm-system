import console from 'node:console';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') {
    throw new Error('Secure AppImage hook requires Linux.');
  }

  const source = path.join(__dirname, 'AppRun');
  const destination = path.join(context.appOutDir, 'AppRun');

  await fs.copyFile(source, destination);
  await fs.chmod(destination, 0o755);

  const expected = await fs.readFile(source);
  const actual = await fs.readFile(destination);

  if (!expected.equals(actual)) {
    throw new Error('Secure AppRun copy verification failed.');
  }

  console.log('PASS: Secure AppRun installed in app output');
};
