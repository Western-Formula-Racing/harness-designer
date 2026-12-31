/** What somebody is called in the projects: asked once, changed whenever they like. */
import type { Me } from "@/collab/types";
import { t } from "@/i18n";
import type { HostedApi } from "./api";
import { askName } from "./parts";

const ask = (api: HostedApi, me: Me, first: boolean): Promise<Me | null> =>
  askName(
    {
      title: t(first ? "live.name.title" : "live.name.title.change"),
      label: t("live.name.label"),
      value: me.person.name,
      confirm: t(first ? "live.name.continue" : "live.name.save"),
      note: t("live.name.note"),
      needed: first,
    },
    (name) => api.setName(name),
  );

/**
 * Asks on the first visit, and does nothing once a name was given. Whoever sends
 * the question away keeps the name the server made up and is asked again next
 * time; without even that there is nothing to show the others, so it comes back.
 * Throws the `signed-out` problem of `api.ts`.
 */
export async function ensureName(api: HostedApi, me: Me): Promise<Me> {
  if (!me.needsName) return me;
  for (;;) {
    const named = await ask(api, me, true);
    if (named) return named;
    if (me.person.name.trim()) return me;
  }
}

/** Gives the same `me` back when it was cancelled. Throws the `signed-out` problem of `api.ts`. */
export async function changeName(api: HostedApi, me: Me): Promise<Me> {
  return (await ask(api, me, false)) ?? me;
}
