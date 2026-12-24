import { Command } from 'commander';
import * as clack from '@clack/prompts';
import pc from 'picocolors';
import { installClaudePlugin, PLUGIN_ID, type InstallFailure } from '../lib/claude-plugin.js';
import { augmentPathWithClaudeDir } from '../lib/env-path.js';

const CLAUDE_SETUP_URL = 'https://code.claude.com/docs/en/setup';

function describeFailure(result: InstallFailure): string {
  const lines: string[] = [];
  if (result.reason === 'command-failed') {
    lines.push(`\`${result.command}\` failed.`);
  } else if (result.reason === 'not-loaded') {
    lines.push('Claude Code reported success, but the plugin is not usable.');
  } else {
    lines.push(`Claude Code was not found, or did not start. Install it first: ${CLAUDE_SETUP_URL}`);
  }
  if (result.output) lines.push(result.output);
  if (result.reason !== 'no-claude') lines.push('If your Claude Code is not up to date, run `claude update` and try again.');
  if (result.previous === 'restored') lines.push('Your previous installation was put back.');
  if (result.previous === 'lost') lines.push('Your previous installation was removed. Run this command again to install the plugin.');
  return lines.join('\n');
}

/** Returns the exit code. */
async function runInstall(): Promise<number> {
  clack.intro(pc.bold('ClusterCode plugin for Claude Code'));
  // Claude Code's installer uses a folder that an open terminal may not have on its PATH yet.
  augmentPathWithClaudeDir();
  clack.log.step('Installing with Claude Code. This can take a minute.');

  const result = await installClaudePlugin();
  if (!result.ok) {
    clack.log.error(describeFailure(result));
    clack.outro('The plugin was not installed or updated.');
    return 1;
  }

  const { version, previous, moved, enabled } = result;
  const unchanged = previous === version && !moved;
  if (unchanged) clack.log.success(`ClusterCode plugin ${version} is already up to date.`);
  else if (previous === version) clack.log.success(`ClusterCode plugin ${version} installed again, from its published source.`);
  else if (previous) clack.log.success(`ClusterCode plugin updated from ${previous} to ${version}.`);
  else clack.log.success(`ClusterCode plugin ${version} installed for all your projects.`);

  if (!enabled) clack.log.warn(`It is turned off. Turn it on with \`claude plugin enable ${PLUGIN_ID}\`.`);
  clack.outro(
    unchanged ? 'Nothing to do.' : 'Restart Claude Code to load it, then tell Claude "log in to ClusterCode".',
  );
  return 0;
}

export const pluginCommand = new Command('plugin').description('Manage the ClusterCode plugin for Claude Code');

pluginCommand
  .command('install')
  .description('Install the ClusterCode plugin in Claude Code on this computer, or update it')
  .action(async () => {
    process.exitCode = await runInstall();
  });
