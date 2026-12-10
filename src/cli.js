import { Command } from 'commander';
import { doctorCommand, exportCollectionsCommand, importCollectionsCommand, validateCommand } from './commands/index.js';
import { MigrateError } from './errors.js';

/** Build the commander program. `deps` carries everything with side effects, so tests can fake it. */
export function buildProgram(deps) {
  const program = new Command();
  program.name('migrate').description('Copy Shopify data between stores (GraphQL Admin API).').exitOverride();
  program.configureOutput({ writeOut: (s) => deps.log(s.trimEnd()), writeErr: (s) => deps.error(s.trimEnd()) });

  const run = (fn) => async (...args) => {
    try {
      deps.exitCode = await fn(...args);
    } catch (e) {
      deps.error(`\nError: ${e instanceof MigrateError ? e.message : e && e.stack ? e.stack : e}`);
      deps.exitCode = 1;
    }
  };

  program.command('doctor').description('Check config, login, and granted scopes for every store').action(run(() => doctorCommand(deps)));

  program
    .command('export')
    .description('Export data from a store')
    .command('collections')
    .description('Export all collections (manual and smart)')
    .requiredOption('--from <nickname>', 'store to read from')
    .action(run((opts) => exportCollectionsCommand(deps, opts)));

  program
    .command('import')
    .description('Import data into a store')
    .command('collections')
    .description('Create or update collections by handle')
    .requiredOption('--to <nickname>', 'destination store')
    .option('--file <path>', 'export folder or collections.json (default: newest export)')
    .option('--dry-run', 'read only: show what would happen, change nothing')
    .action(run((opts) => importCollectionsCommand(deps, { to: opts.to, file: opts.file, dryRun: Boolean(opts.dryRun) })));

  program
    .command('validate <file>')
    .description('Check an export file. Exit 0 SUCCESS, 2 PARTIAL, 3 FAILED')
    .action(run((file) => validateCommand(deps, file)));

  return program;
}
