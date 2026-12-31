import { isIP } from "node:net";
import { AccessSignIn, AllowList, OpenSignIn, TokenChecker, teamKeys, type SignIn } from "./signin.ts";
import type { People } from "./people.ts";
import type { ServerOptions } from "./server.ts";

export type Environment = Record<string, string | undefined>;

/** A setting is missing or wrong. The message is for whoever starts the server. */
export class ConfigError extends Error {}

const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

function need(env: Environment, name: string, what: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is not set. It must be ${what}.`);
  return value;
}

function readOrigins(env: Environment, one: boolean): string[] {
  const what = one
    ? "the address people open, such as https://harness.example.org"
    : "the address people open, such as http://192.168.1.20:7100. Several are separated by commas";
  const origins = need(env, "HARNESS_ORIGIN", what)
    .split(",")
    .map((origin) => origin.trim());
  if (one && origins.length > 1)
    throw new ConfigError("HARNESS_ORIGIN must be one address with HARNESS_AUTH=access.");
  for (const origin of origins) {
    const url = URL.canParse(origin) ? new URL(origin) : null;
    if (!url || !/^https?:$/.test(url.protocol) || url.origin !== origin) {
      throw new ConfigError(
        `HARNESS_ORIGIN: "${origin}" must be exactly like ${what.replace(/^.*such as /, "")}`,
      );
    }
    if (one && url.protocol !== "https:" && !LOCAL_HOST.test(url.hostname)) {
      throw new ConfigError("HARNESS_ORIGIN must start with https:// with HARNESS_AUTH=access.");
    }
  }
  return origins;
}

/** Turns the environment into what the server needs, or says what is wrong with it. */
export function readConfig(env: Environment): ServerOptions & { auth: "access" | "open" } {
  const auth = need(
    env,
    "HARNESS_AUTH",
    '"access" (sign-in through Cloudflare Access) or "open" (nobody signs in)',
  );
  if (auth !== "access" && auth !== "open") {
    throw new ConfigError(`HARNESS_AUTH is "${auth}". It must be "access" or "open".`);
  }
  const data = need(env, "HARNESS_DATA", "the folder where projects are kept");
  const origins = readOrigins(env, auth === "access");
  const host = env.HARNESS_HOST?.trim() || "127.0.0.1";
  if (!isIP(host))
    throw new ConfigError("HARNESS_HOST must be an IP address of this machine, or 0.0.0.0 for all of them.");
  const port = Number(env.HARNESS_PORT?.trim() || 7100);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new ConfigError("HARNESS_PORT must be a port number.");
  const app = env.HARNESS_APP?.trim() || undefined;

  let signIn: (people: People) => SignIn;
  if (auth === "open") {
    signIn = (people) => new OpenSignIn(people);
  } else {
    const team = need(env, "HARNESS_ACCESS_TEAM", "the team name, the part before .cloudflareaccess.com");
    if (!/^[a-z0-9-]+$/.test(team)) {
      throw new ConfigError("HARNESS_ACCESS_TEAM must be only the part before .cloudflareaccess.com.");
    }
    const audience = need(
      env,
      "HARNESS_ACCESS_AUD",
      "the Application Audience (AUD) Tag of the Access application",
    );
    const list = env.HARNESS_ALLOWED?.trim();
    signIn = (people) =>
      new AccessSignIn({
        tokens: new TokenChecker({ team, audience, keys: teamKeys(team) }),
        allowed: list ? new AllowList(list) : null,
        people,
      });
  }
  return { auth, data, origins, host, port, app, signIn };
}
