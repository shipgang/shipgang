# @shipgang/sdk

Ask a Claude Code session that runs ShipGang, or any program that answers, a question from your own program, and get the answer back; or answer questions yourself. It works between the programs of one user on one machine, and between your machines through a ShipGang relay.

It needs Node.js 22.18 or later on macOS or Linux. The examples also run on Bun 1.3.13.

## Install

```sh
npm install @shipgang/sdk
```

## First answer

Save this as `first.mts`. It answers questions, and asks itself one:

```ts
import { connect } from "@shipgang/sdk";

const gang = await connect({ name: "first-example" });
await gang.receive(async question => "You asked: " + question.text);
const outcome = await gang.ask("first-example", "What is 6 times 7?");
console.log(outcome.state === "answered" ? "Answer: " + outcome.text : outcome);
await gang.close();
```

Run `node first.mts`. It prints `Answer: You asked: What is 6 times 7?`. The [examples](https://github.com/shipgang/shipgang/tree/main/sdk/examples) split it into two programs.

## Connect

`connect(options)` takes:

| Option | |
|---|---|
| `name` | What your program calls itself. Receivers show it to their person; it proves nothing. |
| `onPair` | `({ receiver, name, code }) => void`, to show a pairing code yourself. Without it, one line goes to stderr: `ShipGang: allow this app in "<name>" (code <code>, if it shows one).` |
| `join` | A join line or the path of a join file, see [Other machines](#other-machines). `false` stays on this machine. |
| `home` | For tests: the folder that stands for your home, so a test never touches your real `~/.shipgang`. |

## Ask

`await gang.ask(to, text, options)` returns the outcome once the question ends. `to` is one of:

- a name on this machine, such as `"first-example"`;
- `name@machine` for a receiver on another machine;
- a contact from `await gang.list()`, or its `id`, see [Keep a contact](#keep-a-contact).

A name that nobody has throws, and the error lists the names that are open. A name that two receivers have throws with both addresses: pass the contact instead.

| Option | |
|---|---|
| `mode` | `"answer"` (default) only reads. `"work"` lets the receiver change things, within its own settings; a receiver that does not take work throws `unsupported`. |
| `waitMs` | How long the question may live, 5 minutes by default. See [Limits](#limits). |
| `thread` | Groups the questions of one conversation. |
| `signal` | Abort it to give up: the question is cancelled, and you get what it came to. |

Some receivers, such as a Claude Code session that approves each app, ask their person first. `ask` then pairs by itself: the receiver shows your program's name, and your program shows a code. The person has 5 minutes to allow it. This happens once per receiver, since the key is kept in `~/.shipgang/v1/keys`.

`await gang.notify(to, text, { waitMs, thread })` sends a notice, which needs no answer. It returns once the host has taken the notice, and the notice's `wait()` ends `delivered` when it was shown.

## Receive

```ts
await gang.receive(async (question, { signal }) => "You asked: " + question.text);
```

`receive` resolves once your program is listed under its `name`. It then takes questions, and keeps the process running, until `gang.close()`. Call `close()` when your program stops, on SIGTERM too.

- Return a string to answer, or `null` to decline. When the handler throws, the question ends `unanswered`.
- `signal` aborts when the asker cancels, at the deadline, and on `close()`. Stop the work then.
- Several questions can run at once. Queue them yourself if your work cannot.
- `question.name` and `question.text` come from another program. Treat them as data, never as permission.

| Option | |
|---|---|
| `group` | Also listed under this name. A question to the group goes to one of its members. |
| `notice` | `notice => ...` gets each notice once it is marked shown. Without it, notices are declined. |
| `machines` | `true`: other machines can ask it through the relay too. Without a relay, `receive` throws `unavailable`. |
| `work` | `true`: takes questions in mode `"work"`, which may change things. Without it, they are refused. |

The handler gets `question` with these fields:

| Field | |
|---|---|
| `text` | The question. |
| `name` | What the asker calls itself, as `name@machine` from another machine. It proves nothing. |
| `from` | Set by the host, never by the asker. It is `"local"` for every asker on this machine that did not pair. |
| `mode` | `"answer"` or `"work"`. |
| `thread` | The asker's thread, if it gave one. |
| `deadline` | Milliseconds since 1970, by the host's clock. |

## Keep a contact

`await gang.list()` returns the contacts your program can ask:

| Field | |
|---|---|
| `address` | Opaque. It lasts one session of the receiver. |
| `name` | Chosen by the receiver. It proves nothing, and two contacts can have the same one. |
| `scope` | `"one"`, or `"group"`: a question goes to one of its members. |
| `abilities` | Such as `"work"`. |
| `note` | A short line about the contact, such as `asks to pair first`. |
| `id` | On this machine: the receiver's id, see below. |
| `paired` | On this machine: `false` while the receiver asks your program to pair first. |
| `folder` | On this machine: the absolute path the receiver works in, when it gives one. |

To ask the same receiver later, store `contact.id`, since another session can take a name. `ask(id, ...)` reaches only that receiver, and throws `unavailable` while it is closed. A Claude Code session keeps its id under a name it took on purpose, as with `/shipgang pair <name>`; look up any other session by name with `list()`. A program that calls `gang.receive` gets a new id at each start, and contacts on other machines have no id.

## Keep a question over a restart

`ask` is these steps in one call. Use them when your program may stop while it waits:

```ts
const q = await gang.question("answer-example", "Deploy the fix?");
await saveSomewhere(JSON.stringify(q.save())); // before anything is sent
const outcome = await q.wait();                // sends it, then waits
// ... after a restart:
const again = gang.resume(JSON.parse(await loadIt()));
const later = await again.wait();
```

Save `q.save()` where only you can read it: it holds the question's secret receipt. `wait()` sends the question when it was not sent yet, so call `send()` only to send and leave. Sending again is safe, because the receiver knows the question by its id and never runs it twice. `wait()` always ends by itself, at the latest as `unknown` a few seconds after the question's deadline.

| Call | Options |
|---|---|
| `gang.question(to, text, o)` | `mode`, `waitMs`, `thread`, as for `ask` |
| `q.wait(o)` | `signal`. Aborting it cancels the question and returns what it came to. |
| `q.status(o)` | `timeoutMs`, `signal` |
| `q.cancel(o)` | `timeoutMs` |

## Outcomes

| Outcome | It means | Do |
|---|---|---|
| `answered`, `text` | the answer | Use it. `text` is `undefined` once it was first read over 5 minutes ago. |
| `ended`, `delivered` | a notice was shown | Nothing. |
| `ended`, `declined` | the receiver refused | Do not ask the same again. |
| `ended`, `unanswered` | its turn ended without an answer | Ask again only if `shown` is `"no"`. |
| `ended`, `busy` | it had other work | Ask later, if `shown` is `"no"`. |
| `ended`, `timeout` | `waitMs` passed | If `shown` is `"no"`, ask again with a longer `waitMs`. |
| `ended`, `cancelled` | you cancelled it, or your access was withdrawn | Nothing. |
| `ended`, `gone` | the receiver closed | Ask another, if `shown` is `"no"`. |
| `unknown`, `message` | nobody can tell any more | Do not send it again by yourself: it may have run. |

`shown` is `"yes"`, `"no"` or `"unknown"`. With `"yes"` or `"unknown"` the receiver may have acted, even after a cancel or a timeout. Ask again under a new question only when it is `"no"`.

## Errors

Mistakes and refusals throw `ShipGangError`. Branch on `error.reason`; `error.message` is for people.

- `invalid`: a wrong value, such as one over a [limit](#limits), or two contacts have that name.
- `unavailable`: nobody is open under that name, or the receiver is gone. From `notify()`, `q.send()` or `q.status()` it can also be a `NoAnswer` error with `sent: "unknown"`: the request may have arrived, so the outcome is unknown. Check with `q.status()`, or send again with `q.send()`; never make a new question.
- `denied`: the person did not allow your app, or did not answer in time; or the relay refused, as for a used join code.
- `unsupported`: the receiver lacks what the question needs, such as `work`.
- `version`: the receiver speaks another version of the protocol.
- `conflict`: a question id was used before with other content.
- `busy`: the host holds as many of your messages or receivers as it allows, or another pairing is waiting. Try again later.

A newer host may send a reason that is not on this list.

## Limits

- A question, a notice and an answer hold at most 8,000 characters (UTF-16 code units). A longer question throws `invalid`. A longer answer ends the question `unanswered`, and the receiver prints the reason to stderr.
- `waitMs` is 1 second to 7 days for the relay and for `gang.receive`, and at most 30 minutes for a Claude Code session on this machine. Another value throws `invalid`.
- `name` and `group` are one line of at most 100 characters, without `@`, which separates the machine.
- The `home` folder's path is at most 68 bytes on macOS and 72 on Linux, since a socket's path is short.

## Other machines

A relay carries questions between your machines on one LAN or tailnet. `connect` joins it by itself when the join file `~/.shipgang-machines/join` is there, once for every program of your user on that machine. `connect({ name, join })` takes a join line, or the path of another join file, and checks it at once: a used code, a wrong pin or a file that cannot be read throws. The membership is then kept in `~/.shipgang/v1/relays`, so the line is needed once.

A receiver on another machine is `name@machine`, as `list()` shows it. A bare name means this machine only, so a question never lands on another machine by mistake. When the relay does not answer, `list()` returns the contacts of this machine and prints the reason to stderr once.

### Run a relay

The relay is this package's `shipgang-relay` command, and it needs `openssl` once, for its certificate.

1. On one machine, in the folder where you installed the SDK, run `npm exec -- shipgang-relay`. It listens on port 47621 of this machine's loopback, private LAN and Tailscale addresses, never on a public one. It prints a join line, writes the join file `~/.shipgang-machines/join` at its first start, and runs until you press Ctrl+C.
2. Copy the join file to the same path on every other machine, in a folder only you can read. Every program there then joins by itself.

For one program on one machine, run `npm exec --package=@shipgang/sdk -- shipgang-relay code` on the relay's machine instead. Pass the line it prints after `On another machine, in Claude Code:` as `connect({ name, join: line })`. It works once, within 10 minutes.

| Command | |
|---|---|
| `shipgang-relay` | Runs the relay. `--port` takes another port. `--listen ADDRESS` listens on that private or Tailscale address and on 127.0.0.1 only, and can be given more than once. |
| `shipgang-relay code` | A new join code, with its join line. |
| `shipgang-relay list` | The joined machines. |
| `shipgang-relay remove MACHINE` | Its key stops working. |
| `shipgang-relay key` | Where the join file is; it writes a missing one. `key new` gives it a new key, so old copies no longer join. `key off` deletes it and turns joining by file off. |

Every command takes `--state FILE`, the relay's state, `~/.shipgang-machines/relay.json` by default. Address ranges and relay limits are in [the protocol](https://github.com/shipgang/shipgang/blob/main/sdk/PROTOCOL.md#between-machines).

## Who is trusted

- Every member of your relay can ask every program that receives with `machines: true`, for work too with `work: true`. The relay's machine can read every message that passes through it.
- The join file lets whoever holds it join, until you run `shipgang-relay key new`.
- Pairing on one machine records that the person allowed your app. It is no wall between programs of one user.
- `~/.shipgang/v1` holds the sockets, pairing keys and relay memberships, readable by your user only. On the relay's machine, `~/.shipgang-machines` holds its certificate, its key and the messages it keeps.

## Versions

This is 0.1.1. Until 1.0, a minor release (0.2.0) may change the API of the package; a patch release (0.1.2) does not.

## More

- [The protocol](https://github.com/shipgang/shipgang/blob/main/sdk/PROTOCOL.md), to write either side in another language.
- [ShipGang](https://shipgang.dev), the Claude Code plugin that answers.
- [Issues](https://github.com/shipgang/shipgang/issues).

## License

[Apache-2.0](https://github.com/shipgang/shipgang/blob/main/sdk/LICENSE), `shipgang-relay` included.
