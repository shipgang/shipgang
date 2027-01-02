// How a session comes to listen under a name: by itself at the start, with /shipgang pair, or with listen_as.
// A title never takes a name: a hook can set one as well as the person, and the two look the same.
import type { EngineInterface, On } from "claude-code";
import { LISTEN, NO_AT, registerListen, validName } from "./channel-tools";
import { automaticLocal, localHere, stoppedHere, type Preference } from "./local-default";
import { pairedAs, projectOf, rememberedIn, storedIn, takeable, whoTakes } from "./remembered";
import { baseName, nameFrom, ownId, ownName, ownNames } from "./own-name";
import type { Named } from "../contacts/hooks/names";
import { channelBusy, channelHost, channelRevision, endChannel, listening, startChange, takeKept } from "./channel";
import { heldNames } from "./name-locks";

type Outcome = Awaited<ReturnType<typeof startChange>>;

export function scheduleLocal($: EngineInterface, expected?: string) {
  const version = channelRevision();
  // Defer host tool discovery until the interactive session has finished loading.
  const START_MS = 750;
  $.clock.after(START_MS, async () => {
    if (version !== channelRevision() || channelHost() || channelBusy()) return;
    try {
      const pref = await localHere($);
      // A failed take moved the revision itself, so only a listener or a change in progress stops the automatic one.
      if (await takeRemembered($, takeKept(), pref) || channelHost() || channelBusy()) return;
      await startAutomatic($, expected, pref);
    } catch { $.ui.toast("Cannot check Local sharing · open Settings → App access"); }
  });
}

async function startAutomatic($: EngineInterface, expected?: string, pref?: Preference) {
  const own = await ownId($, await $.session.id());
  const setup = await automaticLocal($, expected, async () => ownNames($, Object.keys(await storedIn($, await projectOf($))), own.alias), pref);
  if (!setup || channelHost() || channelBusy()) return;
  const result = await startChange($, { kind: "auto", ...setup, receiver: own.receiver });
  $.ui.toast(result.ok ? "Local on · apps can ask Claude for work · Settings → App access" : "Local not started · " + result.message);
  $.ui.invalidate("ui.render");
}

// The automatic listener gives way to a name taken on purpose, and comes back when that start fails.
async function takeOver($: EngineInterface, start: () => Promise<Outcome>) {
  const gaveWay = !!channelHost();
  if (gaveWay) await endChannel($);
  const result = await start();
  if (!result.ok && gaveWay && !channelHost() && !channelBusy()) await startAutomatic($).catch(() => { $.ui.toast("Local not started again · open Settings → App access"); });
  return result;
}

// What /shipgang pair does: listens without the page, under the session's name unless another is given. It gives no app access.
export async function openPairing($: EngineInterface, wanted?: string): Promise<string> {
  const host = channelHost();
  if (wanted !== undefined && !validName(wanted)) return "Not a name: use one line of text.";
  if (wanted?.includes("@")) return "Not a name. " + NO_AT + ".";
  // A name this project took already is listened as at once, as Listen as does; only a new name waits for an app.
  // The automatic name asked for on purpose is taken too, so it keeps its contact for the sessions after.
  if (wanted !== undefined && (wanted === host?.alias ? host.local && !host.taken
    : pairedAs(takeable(await storedIn($, await projectOf($)), !!await localHere($)), wanted))) {
    const result = await listenAs($, undefined, wanted);
    const now = channelHost();
    return now?.alias === wanted && !now.local ? result + " New apps can ask to pair too: press Allow above the prompt." : result;
  }
  if (host?.local) return "Local sharing is on here, so every app on this account can already ask @" + host.alias + ". Stop it in /shipgang, App access, to pair instead.";
  if (host && wanted !== undefined && wanted !== host.alias) return "Already listening as @" + host.alias + ". Stop here in /shipgang, App access, to take another name.";
  let alias = host?.alias ?? wanted;
  if (!alias) {
    try { alias = await freeName($); } catch { return "Cannot check which names are taken. Try again, or use /shipgang pair <name>."; }
  }
  const result = await startChange($, { kind: "listen", alias });
  if (!result.ok || result.message.startsWith("Waiting")) return result.message;
  $.ui.invalidate("ui.render");
  return "Listening as @" + alias + " for 5 minutes. Pair from the app now, then press Allow above the prompt.";
}

async function freeName($: EngineInterface) {
  const project = await projectOf($);
  return ownName($, project, Object.keys(await storedIn($, project)));
}

export async function suggestName($: EngineInterface) {
  return channelHost()?.alias ?? freeName($);
}

// What the button "Listen as @name" does, for a session told to take a role's name; it never pairs.
async function listenAs($: EngineInterface, agentId: unknown, name: unknown): Promise<string> {
  if (agentId !== undefined) return "Not done: only the main session can listen as a name.";
  // A name somebody took on purpose is never the session's own, even when its title or project is called so.
  const host = channelHost();
  const own = host?.local && !host.taken && host.alias === name;
  if (name === undefined || name === baseName() && !own && !pairedAs(await storedIn($, await projectOf($)), name)) return openPairing($);
  if (!validName(name)) return "Not done: that is not a valid name.";
  if (name.includes("@")) return "Not done. " + NO_AT + ".";
  if (host?.taken && host.alias === name) return "Already listening as @" + name + ".";
  // With Local on the person has allowed every app already, so any free name can be taken; an automatic one gives way.
  const local = !!await localHere($);
  if (host && !(host.local && !host.taken && local)) return "Not done: this session already shares as @" + host.alias + ". The person can stop that in /shipgang, App access.";
  const project = await projectOf($);
  const open = !pairedAs(await rememberedIn($, project), name);
  if (open && !local) return "Not done: no app is paired with @" + name + " in this project yet. The person runs /shipgang pair " + name + " and allows the app once.";
  if (!own && (await heldNames($, project, [name])).length) return "Not done: another live session listens as @" + name + ".";
  const result = await takeOver($, async () => {
    const started = await startChange($, { kind: "listen", alias: name, open });
    if (!started.ok || !channelHost() || await listening($)) return started;
    await endChannel($);
    return { ok: false, message: "another live session listens as @" + name + "." };
  });
  if (!result.ok) return "Not done: " + result.message;
  $.ui.invalidate("ui.render");
  return "Listening as @" + name + (open ? ". Every app on this account can ask this session now." : ". Its paired apps can ask this session now.");
}

// Listens by itself only where the rule in whoTakes says so, and never after Stop here in this session.
async function takeRemembered($: EngineInterface, name: string | undefined, pref: Preference | undefined) {
  const [project, session] = await Promise.all([projectOf($), $.session.id()]);
  await registerListen($).catch(() => false);
  if (await stoppedHere($, session)) return false;
  const saved = takeable(await storedIn($, project), !!pref);
  const alias = whoTakes(saved, { session, kept: name });
  const host = channelHost();
  if (!alias || channelBusy() || host && !(host.local && !host.taken)) return false;
  const open = !pairedAs(saved, alias)?.keys.length;
  const result = await takeOver($, () => startChange($, { kind: "listen", alias, open }));
  if (!result.ok) return false;
  $.ui.toast("Listening as @" + alias + (open ? " for every app" : " for paired apps") + " · Settings → App access");
  $.ui.invalidate("ui.render");
  return true;
}

// Stop here is the person's: only what the person types or presses starts sharing again.
async function modelListens($: EngineInterface, agentId: unknown, name: unknown) {
  if (await stoppedHere($, await $.session.id())) return "Not done: the person stopped sharing in this session. They start it again with /shipgang pair <name>.";
  return listenAs($, agentId, name);
}

export function takeHooks(on: On, here: Named) {
  nameFrom(here);
  on("tool.run", { tool: LISTEN }, async ($, e) => ({ result: await modelListens($, e.agentId, e.name) }))
    .catch(() => ({ deny: "Listening not confirmed. Check Settings → App access." }));
}
