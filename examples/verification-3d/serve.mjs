import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { serve as serveExamples } from '../browser-samples/serve.mjs';
export function serve(port = 0) { return serveExamples(port, '../verification-3d/index.html'); }
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { url } = await serve(Number(process.argv[2] ?? 4173));
  console.log('Relay Yard: ' + url + '  (Ctrl+C to stop)');
}
