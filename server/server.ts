import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AppFiles } from "./app.ts";
import type { Disk } from "./disk.ts";
import { SERVER_LIMITS, type ServerLimits } from "./limits.ts";
import { Live } from "./live.ts";
import type { People } from "./people.ts";
import type { SignIn } from "./signin.ts";
import { StartError, Store } from "./store.ts";
import { Web } from "./web.ts";

export interface ServerOptions {
  data: string;
  /** every address the app is opened at */
  origins: readonly string[] | ((port: number) => string[]);
  signIn(people: People): SignIn;
  host?: string;
  port?: number;
  /** the folder of the built app */
  app?: string;
  disk?: Disk;
  limits?: Partial<ServerLimits>;
}

export interface RunningServer {
  port: number;
  store: Store;
  /** Lets everybody know, finishes what is being written and closes the files. */
  stop(): Promise<void>;
}

const UNLOAD_MS = 60_000;

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const limits = { ...SERVER_LIMITS, ...options.limits };
  const app = options.app === undefined ? null : new AppFiles(options.app);
  await app?.load().catch((error: unknown) => {
    throw new StartError(`There is no built app in ${options.app} (${String(error)})`);
  });
  const store = await Store.open(options.data, limits, options.disk);
  const signIn = options.signIn(store.people);
  let live: Live | undefined;
  try {
    await signIn.start().catch((error: unknown) => {
      throw new StartError(`The sign-in cannot start (${String(error)})`);
    });
    const server = createServer({
      headersTimeout: limits.headersMs,
      requestTimeout: limits.requestMs,
      connectionsCheckingInterval: limits.headersMs / 3,
      // The tunnel keeps connections for 90 s and uses them again. With the
      // usual 5 s it picks one that was just closed, and downloads fail with 502.
      keepAliveTimeout: 120_000,
    });
    server.maxConnections = 1_000;
    const listening = new Promise<void>((resolve, reject) =>
      server.once("error", reject).once("listening", resolve),
    );
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1");
    await listening.catch((error: unknown) => {
      throw new StartError(`Cannot listen on port ${options.port} (${String(error)})`);
    });
    server.on("error", (error) => console.error(`[server] ${String(error)}`));
    const { port } = server.address() as AddressInfo;

    live = new Live({ limits, people: store.people, find: (id) => store.projects.get(id) });
    const origins = typeof options.origins === "function" ? options.origins(port) : options.origins;
    const web = new Web({ store, live, signIn, limits, origins, app });
    server.on("request", (request, response) => void web.request(request, response));
    server.on("upgrade", (request, socket, head) => void web.upgrade(request, socket, head));
    const unloading = setInterval(() => store.unloadIdle(), UNLOAD_MS);

    let stopping: Promise<void> | null = null;
    const stop = async (): Promise<void> => {
      clearInterval(unloading);
      signIn.stop();
      server.close();
      // what is being written first, then the lines, then the lock on the folder
      const stored = store.stop();
      await live!.stop();
      server.closeAllConnections();
      await stored;
    };
    return { port, store, stop: () => (stopping ??= stop()) };
  } catch (error) {
    signIn.stop();
    await live?.stop();
    await store.stop();
    throw error;
  }
}
