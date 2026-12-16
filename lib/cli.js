#!/usr/bin/env node
/**
 * `dsh-codex-adapter` — authorization commands for the Codex route.
 *
 * Commands never print credential material: status reports metadata, and the
 * login flow only forwards what the provider asks the human to see.
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { CodexCredentialStore, credentialPath } from "./index.js";
import { codexCliAuthPath, createCodexAuth } from "./auth.js";
import { createAccounts } from "./accounts.js";

const USAGE = `dsh-codex-adapter — Codex route authorization

Usage:
  dsh-codex-adapter status            Report the stored credential's metadata
  dsh-codex-adapter login             Sign in through the provider's OAuth flow
  dsh-codex-adapter logout            Forget the primary account in this document
  dsh-codex-adapter import [path]     Copy the Codex CLI login (default: $CODEX_HOME/auth.json)
  dsh-codex-adapter help              Show this text

Options:
  --credential-file <path>   Use another credential document (absolute path)
  --export-credential-file <path>
                             Copy the Codex CLI login into <path> instead of the default document
`;

function parseArgs(argv) {
  const args = { command: argv[0] ?? "help", positional: [], credentialFile: undefined, exportFile: undefined };
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--credential-file") args.credentialFile = argv[++index];
    else if (token === "--export-credential-file") args.exportFile = argv[++index];
    else args.positional.push(token);
  }
  return args;
}

/**
 * Terminal interaction for the provider's login flow.
 * @returns prompt/notify callbacks backed by stdin/stdout.
 */
function terminalInteraction() {
  const terminal = createInterface({ input: stdin, output: stdout });
  return {
    async prompt(prompt) {
      const hint = prompt.placeholder === undefined ? "" : ` (${prompt.placeholder})`;
      if (prompt.type === "select") {
        stdout.write(`${prompt.message}\n`);
        prompt.options.forEach((option, index) => {
          stdout.write(`  ${index + 1}. ${option.label}${option.description === undefined ? "" : ` — ${option.description}`}\n`);
        });
        const answer = (await terminal.question(`Choose 1-${prompt.options.length} [1]: `)).trim();
        const chosen = prompt.options[Number.parseInt(answer === "" ? "1" : answer, 10) - 1];
        return chosen === undefined ? prompt.options[0].id : chosen.id;
      }
      return (await terminal.question(`${prompt.message}${hint}: `)).trim();
    },
    notify(event) {
      if (event.type === "info") {
        stdout.write(`${event.message}\n`);
        for (const link of event.links ?? []) stdout.write(`  ${link.label ?? link.url}: ${link.url}\n`);
        return;
      }
      if (event.type === "auth_url") {
        stdout.write(`Open ${event.url}\n`);
        if (event.instructions !== undefined) stdout.write(`${event.instructions}\n`);
        return;
      }
      if (event.type === "device_code") {
        stdout.write(`Enter code ${event.userCode} at ${event.verificationUri}\n`);
        return;
      }
      stdout.write(`${event.message}\n`);
    },
    close() {
      terminal.close();
    }
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "help" || args.command === "--help" || args.command === "-h") {
    stdout.write(USAGE);
    return 0;
  }
  const store = new CodexCredentialStore(credentialPath(args.credentialFile));
  const auth = createCodexAuth({ store: createAccounts(store).loginStore });

  if (args.command === "status") {
    stdout.write(`${JSON.stringify(await auth.status(), null, 2)}\n`);
    return 0;
  }

  if (args.command === "import") {
    const source = args.positional[0] ?? codexCliAuthPath();
    const credential = await auth.importFrom(source);
    stdout.write(`Imported the Codex CLI login from ${source}\n`);
    stdout.write(`Stored ${credential.email ?? credential.accountId ?? "the account"} in ${store.filename}\n`);
    return 0;
  }

  if (args.command === "logout") {
    await auth.logout();
    stdout.write(`Signed out the primary account in ${store.filename}\n`);
    return 0;
  }

  if (args.command === "login") {
    const interaction = terminalInteraction();
    try {
      const credential = await auth.login(interaction);
      stdout.write(`Signed in as ${credential.email ?? credential.accountId ?? "the account"}\n`);
      stdout.write(`Stored in ${store.filename}\n`);
      return 0;
    } finally {
      interaction.close();
    }
  }

  stdout.write(`Unknown command: ${args.command}\n\n${USAGE}`);
  return 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  }
);
