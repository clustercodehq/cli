import { Command } from 'commander';
import * as clack from '@clack/prompts';
import { matchAccounts, removeAccount, saveAccount, savedAccounts } from '../lib/accounts.js';
import { print, reportErrors, signedIn, signedInOptions, table } from '../lib/signed-in.js';
import { releaseStdin } from '../lib/tty.js';
import { fail } from '../lib/user-error.js';
import { signIn } from './login.js';

export const accountsCommand = new Command('accounts').description('Manage the ClusterCode accounts saved on this computer');

accountsCommand
  .command('list', { isDefault: true })
  .description('List the saved accounts, newest sign-in first')
  .option('--json', 'Output raw JSON')
  .action((opts: { json?: boolean }) => {
    const accounts = savedAccounts().map((a) => ({ email: a.email, signedInAt: a.createdAt || null, usedByWorker: a.own }));
    print(opts, accounts, table(
      accounts.map((a) => [a.email, `signed in ${a.signedInAt ?? 'at an unknown time'}${a.usedByWorker ? ', used by the worker here' : ''}`]),
      'Nobody is signed in. Run `clustercode accounts add`.',
    ));
  });

accountsCommand
  .command('add')
  .description('Sign in an account and keep it beside the others. The worker\'s login stays as it is')
  .option('--no-browser', 'Sign in with a browser on another computer, and paste the result here')
  .action((opts: { browser: boolean }) => reportErrors(async () => {
    // See `login`: a prompt without a terminal ends the process without an error.
    process.exitCode = 1;
    try {
      let email = '';
      const result = await signIn({
        browser: opts.browser,
        save: (creds) => {
          saveAccount(creds);
          email = creds.email;
          return { switchedAccount: false };
        },
      });
      if (!result.success) fail(result.error || 'Nobody signed in.');
      clack.log.success(`Saved ${email}. Commands use it from now on, except in a repository linked to another account's project.`);
      process.exitCode = 0;
    } finally {
      releaseStdin();
    }
  }));

accountsCommand
  .command('remove')
  .argument('<email>', 'The account to forget')
  .description('Forget a saved account on this computer')
  .action((wanted: string) => reportErrors(async () => {
    // The whole address: a part of one is fine for reading, not for removing.
    const account = matchAccounts(savedAccounts(), wanted).find((a) => a.email.toLowerCase() === wanted.trim().toLowerCase());
    if (!account) return fail(`No saved account "${wanted}". Give the whole address; \`clustercode accounts\` lists them.`);
    if (account.own) fail(`${account.email} is the CLI's own login, which the worker here uses. \`clustercode login\` replaces it.`);
    removeAccount(account);
    console.log(`Forgot ${account.email} on this computer.`);
  }));

export const whoamiCommand = signedInOptions(new Command('whoami'))
  .description('Show the account, its tenants and this repository\'s project')
  .action(signedIn(async (ws, opts) => {
    const { email, baseUrl } = ws.session;
    print(opts, { email, baseUrl, tenants: ws.tenants, link: ws.link }, [
      `Account: ${email}`,
      `Server: ${baseUrl}`,
      'Tenants:',
      ...ws.tenants.map((t) => `  ${t.name}  ${t.id}`),
      ws.link ? `This repository: project ${ws.link.projectName}, in tenant ${ws.tenantName(ws.link.tenantId)}` : 'This repository: not linked to a project',
    ].join('\n'));
  }));
