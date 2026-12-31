import { backup, check, type Report } from "./backup.ts";
import { ConfigError, readConfig } from "./config.ts";
import { startServer } from "./server.ts";
import { StartError } from "./store.ts";

const STOP_MS = 15_000;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

async function serve(): Promise<void> {
  const config = readConfig(process.env);
  // Every message and request is dealt with where it arrives. Should something
  // slip through all the same, going on is right: what counts is on the disk,
  // and stopping would throw everybody out for the mistake of one.
  process.on("uncaughtException", (error) => console.error("[server] unexpected:", error));

  const starting = startServer(config);
  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    say(`${signal}: stopping`);
    setTimeout(() => {
      console.error("[server] stopping takes too long");
      process.exit(1);
    }, STOP_MS).unref();
    void starting.then((server) => server.stop()).then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  const server = await starting;
  if (config.auth === "open") {
    console.warn(
      "WARNING: nobody has to sign in. Everybody who can reach this machine can read, change and delete\n" +
        "every project here and use any name. For trying it out at home with test drawings only.",
    );
  }
  if (config.app === undefined)
    console.warn("HARNESS_APP is not set: this server hands out no app, only projects.");
  say(`Listening on ${config.host}:${server.port} for ${(config.origins as string[]).join(", ")}`);
}

function print({ lines, problems }: Report): void {
  for (const line of lines) say(line);
  say(problems === 0 ? "Everything is whole." : `${problems} damaged.`);
  process.exitCode = problems === 0 ? 0 : 1;
}

try {
  const [command, folder, ...rest] = process.argv.slice(2);
  if (command === undefined) {
    await serve();
  } else if (command === "--check" && folder && rest.length === 0) {
    print(await check(folder));
  } else if (command === "--backup" && folder && rest.length === 0) {
    const data = process.env.HARNESS_DATA?.trim();
    if (!data)
      throw new ConfigError("HARNESS_DATA is not set. It must be the folder where projects are kept.");
    const copied = await backup(data, folder);
    for (const line of copied.lines) say(line);
    const { lines, problems } = await check(folder);
    // what is wrong with the source cannot always be seen in what could be copied of it
    print({ lines, problems: Math.max(problems, copied.problems) });
  } else {
    throw new ConfigError(
      "Use: node main.ts, node main.ts --backup <new folder>, or node main.ts --check <folder>",
    );
  }
} catch (error) {
  const expected = error instanceof ConfigError || error instanceof StartError;
  console.error(expected ? error.message : error);
  process.exit(1);
}
