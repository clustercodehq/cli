import { Command, Option } from 'commander';
import { readInput } from '../lib/read-input.js';
import { signedIn, signedInOptions, type SignedInOptions } from '../lib/signed-in.js';
import { fail } from '../lib/user-error.js';

export const apiCommand = signedInOptions(new Command('api'))
  .argument('<path>', 'The address after the server, such as /api/projects')
  .addOption(new Option('-X, --method <method>', 'GET, or POST when there is a body').choices(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']))
  .option('-d, --data <json>', 'The body')
  .option('--input <path>', 'The body from a file, or - to read it from a pipe')
  .description('Send one request to ClusterCode\'s API with your login, for what has no command yet')
  .addHelpText('after', '\nThe API is the console\'s own and can change without notice. A command, where there is one, is safer.')
  .action(signedIn(async (ws, opts: SignedInOptions & { method?: string; data?: string; input?: string }, path: string) => {
    if (opts.data !== undefined && opts.input !== undefined) fail('Give --data or --input, not both.');
    const text = opts.input !== undefined ? readInput(opts.input) : opts.data;
    let body: unknown;
    if (text !== undefined) {
      try { body = JSON.parse(text); } catch (e) { fail(`The body is not JSON: ${(e as Error).message}`); }
    }
    const method = opts.method ?? (body === undefined ? 'GET' : 'POST');
    if (method === 'GET' && body !== undefined) fail('A GET has no body. Put the values in the address.');
    console.log(JSON.stringify(await ws.session.request(method, path.startsWith('/') ? path : `/${path}`, body), null, 2));
  }));
