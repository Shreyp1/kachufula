// Lets Node tests import .sql files as text, the way the Worker build does.
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  export async function load(url, context, next) {
    if (url.endsWith('.sql')) {
      const text = await readFile(new URL(url), 'utf8');
      return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(text) + ';' };
    }
    return next(url, context);
  }
`));
