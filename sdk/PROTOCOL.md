# ShipGang protocol, version 1

Version 1 only gets additions that an older program can ignore; anything else would be version 2.

A program asks another program, usually an agent session that a person has open, and gets one answer. Both can be on one machine or on two. This document is enough to write either side in any language. `sdk/src/protocol.ts` holds the same rules as code.

The words must, may and never are meant literally.

## Parties

- **Sender**: asks questions and sends notices.
- **Receiver**: takes them, and answers questions.
- **Host**: what a sender connects to. On one machine the receiver is its own host. Between machines a relay is the host, and receivers collect from it.

A sender uses the same operations with both hosts.

## Requests

A request is one JSON object. A response is one JSON object: the result, or `{ "error": { "reason", "message" } }`.

| Field | |
|---|---|
| `v` | `1`. A host that does not speak it answers `version` and lists the versions it speaks in `error.supported` |
| `op` | the operation |
| `requires` | optional list of names the other side must understand, see Requires. If it does not know one, it answers `unsupported` and does nothing |

There is no session to set up: every request stands alone. An absent field and its default mean the same; `null` is a wrong value, not an absent one. A request without `v` is `invalid`.

A field the reader does not know is ignored, unless `requires` names it. A field it knows with a wrong value is `invalid`. A reader must accept states and reasons it does not know. A `state` it does not know is not final: it goes on asking until the deadline, as for `open`. If it still lasts a few seconds after the deadline, the reader stops and counts the outcome as unknown, as for `open`: the message may have been acted on, so it is not sent again. A `reason` it does not know, of an end or of an error, means not answered.

`message` is for people. Programs read `reason`:

| Reason | |
|---|---|
| `invalid` | the request breaks a rule of this document |
| `version` | another version is needed |
| `unsupported` | the ability, or an entry of `requires`, is not there |
| `denied` | not paired, not a member, or the receipt is wrong |
| `unavailable` | nobody at that address, or no record of that id. It does not prove that nothing was delivered |
| `conflict` | the id was used before with other content |
| `taken` | another receiver has claimed the message |
| `busy` | the host holds as many open messages, kept messages or receivers of this sender as it allows: 1,000 open, 20,000 kept (ended ones included) and 256 receivers for the SDK's hosts and the relay. It may try again later |

### Requires

At most 64 entries, each a name of 1 to 64 characters of `A-Z a-z 0-9 _ . -` that starts with a letter or digit; a name given twice counts once. Every field of this version counts as understood.

- On every operation but `send`, the host checks them: a name that is not a field of this version, one of its abilities or one of its own operations is `unsupported`.
- On `send`, the names the host does not understand itself, and `work` for mode `work`, are for the receiver: at least one receiver at `to` must list all of them in its `abilities`, or the host answers `unsupported`. The message is offered only to such receivers.
- A name in `requires` that is not a field of this version is a field the host carries: it keeps that field of the request as it came and gives it to the receiver in the message, with `requires`. Carried fields, written together as one JSON object, count toward `limits.text` with the text. A carried field never replaces one the host sets: where both have a name, the host's wins.

### Text and names

A length is counted in UTF-16 code units. The host refuses with `invalid`:

- `text`, of `send` and `finish`: longer than `limits.text`; a lone surrogate; a control character (Unicode `Cc`) other than line feed and tab; a line or paragraph separator (`Zl`, `Zp`); U+FFF9 to U+FFFB; or a `Default_Ignorable_Code_Point` other than U+200C, U+200D, U+FE00 to U+FE0F and U+E0100 to U+E01EF, which scripts and emoji need.
- `name` of every request on a socket or to a relay, and `name` and `group` of `receive`: as `text`, with a limit of 100, and also a line feed or tab, no character but white space, or `@`, since other machines see it as `name@machine`.
- `thread`: as `name`, but `@` is allowed.
- An address, `instance`, `offer` or `claim`: empty, longer than 300, a lone surrogate or a control character.

### Largest response

A reader must accept a response of up to 65,536 bytes on a socket of this machine and up to 1,048,576 bytes between machines. A `receive` response stops adding messages at 524,288 bytes of UTF-8 JSON, but always holds one message when there is one. A `list` is cut after the last contact that fits in 1,048,576 bytes; on a socket a receiver lists only itself.

## Sender operations

### hello

Asks for nothing and changes nothing. Also the way to check that a host is alive.

Result: `versions`, `name`, `abilities` of the host itself, `access` (`open`, `pair` or `member`) and `limits`: `text`, the longest text in UTF-16 code units (the `length` of JavaScript and Java); `waitMs`, the longest life of a message; `holdMs`, how long it may hold a request open; `keepMs`, how long a finished message can still be looked up, at least one hour. It never changes for an address. The SDK's hosts and the relay answer `text` 8,000, `waitMs` 7 days, `holdMs` 25 seconds and `keepMs` one day; a Claude Code session with ShipGang answers `waitMs` 30 minutes on its socket. After a pause of its own, such as sleep, a host answers the requests already waiting before it forgets anything.

On a socket of this machine, `hello` may also return `folder`: the absolute path the receiver works in, so an app can show only the sessions of one project. It is one line of at most 1,024 characters, without control or invisible characters; a reader ignores one that is not. It never goes through a relay or to another machine: a relay's `hello` and `list` never carry it, and a program ignores one a relay sends.

### list

Result: `contacts`, each with `address`, `name`, `scope` (`one` or `group`), `abilities`, and an optional `note`. A group lists the union of its receivers’ abilities. That does not promise any one receiver has them all: if none has everything a message needs, `send` returns `unsupported`. A receiver that is its own host lists itself. Names are chosen by the other side and prove nothing. Two contacts can have the same name: a program must not pick one by itself.

An address is opaque: up to 300 characters without control characters. A message to `one` never goes to another receiver, also when that one is closed. A message to a `group`, such as the open terminals of a project, goes to one of them.

A host that has lost its records must take new addresses and never use its old ones again. A `send` to an old address gets `unavailable`.

### send

| Field | |
|---|---|
| `id` | UUID made by the sender |
| `receipt` | random secret made by the sender, at least 128 bits, written with 22 to 200 characters of `A-Z a-z 0-9 _ -`. Whoever holds it can read the answer and cancel |
| `age` | milliseconds since the sender made the id, by its own clock, measured when it writes the request; 0 or absent for an immediate first try. A host that does not know the id refuses it with `unavailable` when `age` is more than half of `limits.keepMs`: it may have known the id and forgotten it |
| `to` | an address from `list` |
| `kind` | `question` or `notice` |
| `text` | plain text, at most `limits.text` long together with the fields that `requires` carries (counted as their JSON), no control characters except line feed and tab, no invisible ones |
| `thread` | optional; groups the messages of one conversation |
| `mode` | `answer` (default: the receiver only reads) or `work` (it may change things, within its own permissions). Needs the ability `work` and the receiver's consent for this sender |
| `waitMs` | how long the message may live, from one second to `limits.waitMs`, default 5 minutes. The host fixes the deadline when it first accepts the message, and never offers it to a receiver after that |
| `inbox` | optional: where the answer goes, see Inbox. Without it the answer is read with `status` |

Result: a snapshot.

The sender must keep `id`, `to` and `receipt` **before** it writes the request. If no response comes, the outcome is unknown: it asks with `status`. `unavailable` is no proof: the request may still be on its way. To retry safely, send the same request to the same address with the same id and receipt, or `cancel` that id at the same host. In either case count `age` at the moment of writing, including any time spent finding or connecting to the host. The same id from the same sender with the same `receipt`, `to`, `kind`, `text`, `thread`, `mode`, `waitMs`, `inbox`, `requires` (in any order) and carried fields returns the current snapshot and starts nothing. `age` is not compared, and a default counts as given: an absent `mode` equals `answer`, an absent `waitMs` 5 minutes. With anything else it is `conflict`, without a snapshot. A sender never sends an unconfirmed question under a new id or through another host.

### inbox

`inbox`, of `send`, is an address of a receiver of the sender's own member on the same host, such as the `address` or `groupAddress` that its `receive` returned. Any other is `invalid`. It needs the ability `inbox` of the host.

The answer then arrives there as one message, and never in a snapshot. It has the kind `reply` and `replyTo`, the id of the question, and waits there for as long as `limits.waitMs` allows. A question that ends without an answer (`timeout`, `declined`, `unanswered`, `busy`, `gone`) puts one `reply` there too, with `text` `""` and `state` `ended` with `reason` and `shown` as `status` returns them; one that is `cancelled`, also as its sender's machine leaves, puts none. An answer has no `state`. Its `from` and `name` are the receiver's that claimed it, or, when none did, the address's member and name.

### status

Fields `id`, `receipt`, optional `after` (a revision) and `holdMs`. Without `after` it returns at once. With it, the host answers as soon as the revision is higher, or with the current snapshot when `holdMs` is over. It may answer earlier. A finished message is returned at once.

### cancel

Fields `id`, `receipt`, `age` as in `send`. Result: a snapshot. If the host knows the message is still unclaimed, it ends with `shown: "no"` and will not run. After a claim the answer is refused, but work that has started is not undone. It never stops anything else the receiver is doing. Cancelling a finished message returns its snapshot unchanged.

For an unknown id the host keeps a cancellation for `limits.keepMs`: a late `send` with the same receipt gets that snapshot and does not run. Its `shown` is `unknown`, since the host might have lost the original record. If `age` is too high the host returns `unavailable` instead and keeps nothing. A sender that knows it has never sent the request can cancel locally with `shown: "no"`. A copy saved before sending is not proof that the original was never sent.

## Snapshot

| Field | |
|---|---|
| `id`, `revision` | `revision` grows with every change |
| `state` | `open`, then `answered` or `ended`. Neither of the last two ever changes |
| `shown` | `no`, `yes` or `unknown`: whether the receiver's person or agent got it. `unknown` is not `no` |
| `reason` | with `ended`, see below |
| `text` | the answer. The host keeps it until 5 minutes after the first `status`, repeated `send` or `cancel` that returns it to the sender, and no longer than `limits.keepMs`. After that the state stays `answered`, without `text` |
| `deadline` | milliseconds since 1970, by the host's clock. It is for people: the clocks of two machines may differ |
| `leftMs` | milliseconds left until `deadline` as the host writes the response. A reader times the message from it, on a clock of its own that only moves forward. An older host may leave it out; a reader then uses `deadline` |

| Reason of `ended` | |
|---|---|
| `delivered` | a notice was shown |
| `declined` | the receiver refused |
| `unanswered` | its turn ended without an answer |
| `busy` | it had other work |
| `cancelled` | by the sender, or access was withdrawn |
| `timeout` | the deadline passed |
| `gone` | the receiver closed, see `close` |

Every accepted message ends exactly once, and the end is final: the same id never runs later. Only an ended message with `shown: "no"` may be asked again under a new id. The host says `no` only when it knows the receiver did not act. With `yes` or `unknown` it may have been acted on, and a cancel or timeout after the claim does not change that.

## Receiver operations

A receiver that is its own host does the same inside its program. With a relay it calls:

### receive

Fields: `name`, `instance` (random, the same while the program runs), optional `group`, `abilities`, optional `holdMs` and optional `claims`, at most 1,000 of those it is working on. The host answers when there is something new for this instance or the time is over; messages it was offered before and has not claimed come with that answer. Calling it also puts the receiver on the list; a member that never calls it is not listed. A group belongs to one member: other members can address it, not join it. Result: `address`, where this instance can be reached and which it can give as `inbox`; `groupAddress`, its group's address when it gave `group`, which it can give as `inbox` too; and `messages`, each with `offer`, `id` (the sender's id of the message), `to` (the address it was sent to: this instance's or its group's), `from`, `name`, `kind`, `text`, `thread`, `mode`, `deadline` and `leftMs` as in a snapshot, and `requires` with its fields when the sender gave it.

`ended` lists those of `claims` that are over, by a cancel or the deadline, and the host answers at once when there is one. The receiver should stop that work.

`offer` stands for this message at this instance. A message is offered only to an instance that has the abilities it needs: a group can hold older programs.

`from` is set by the host from the key that was used, never copied from the request.

A message that is not claimed is offered again. A receiver that cannot take it now, but later can, does nothing. One that does not want the sender to wait claims it and finishes with `busy`.

A response, as large as Largest response says, holds new offers first, then earlier offers in order of least recently offered to this instance, oldest message first on ties. The rest wait for the next call. After a failed `receive`, call it again with `holdMs: 0` to recover missed offers, then resume waiting.

### claim

Field `offer`. Exactly one receiver gets `{ "claim" }`, a secret for the next steps. The others get `taken`. A cancelled or late message cannot be claimed: `unavailable`. The claim is the start: a receiver must have it **before** it does anything with the message, and the deadline then only limits the answer. A receiver that gets no response to its claim must not act; the same offer again returns the same claim. The host stores the claim before it answers. From then on `shown` is `unknown`. A claimed message is never offered to anyone else, even when the receiver disappears: running it twice is worse than not answering.

### shown

Field `claim`. The turn has started, or the person sees it. A notice ends here with `delivered`.

### release

Field `claim`. The receiver has not acted on the message and gives it back: `shown` is `no` again, the claim is void, and it is offered again. Not possible after `shown`: `invalid`.

### finish

Fields `claim`, `outcome` (`answered`, `declined`, `unanswered`, `busy`) and `text` with `answered`. Only a question can be `answered`. The first result counts: it never replaces a message that has ended, and the same call again returns it. Without an earlier `shown`, `answered` makes `shown` `yes`. With `unanswered` it stays `unknown`: the turn may have run. With `declined` or `busy` the receiver states it did not act, so `shown` becomes `no`. The result and its message to an inbox are stored in one step, so a repeat never makes a second one, and a `reply` never gets one of its own.

### close

Field `instance`. The receiver is closing. Messages to it alone that nobody claimed, and those it has shown, end with `gone`; a relay does the same for an instance that is silent for a day. Nothing is released by this: what was claimed and not shown ends with `gone` too, and `shown` stays `unknown`. A receiver that has not started a message calls `release` before it closes. Result: `{}`. The three operations before it return the snapshot. A receiver on its own socket ends with its socket, and the sender knows only that it is `unavailable`.

## Abilities

`work`, of a contact, and `inbox`, of a host. A list has at most 64. A missing name means it is not there, and using it is refused. An ability says what is possible, not what this sender may do. Names of your own start with `x-`: fields, abilities, operations, and values of `state`, `reason`, `outcome` and `kind`. Every other name belongs to this document. A host takes an own value in a request only if it knows it, else the request is `invalid`. An operation of your own is listed in the host's abilities. `hello` and the error object keep their shape in every version, so a reader can always learn which versions the other side speaks.

## Order

Order is not promised. A host should offer messages in the order it accepted them.

## Same machine

- Folder `~/.shipgang/v1`, mode 0700, owned by the user. Each receiver listens on its own socket in it, mode 0600, with a name that is random at every start and ends in `.sock`. It listens under another name first and renames the socket when it is ready.
- A socket offers `hello`, `list`, `send`, `status`, `cancel` and `pair`. The receiver collects inside its own program.
- One connection carries one request line and one response line, UTF-8 JSON, at most 64 KB each. A line that is not a JSON object, or is longer, gets `invalid`, and the connection closes; between machines the same holds for a body.
- To find receivers, a sender reads the folder and says `hello` to all sockets at once and drops those that do not answer within 300 ms: a suspended program accepts and stays silent. When the name, address or id it was given then finds nobody, it says `hello` once more to the silent ones, all at once, with 2 s to answer, before it says nobody is open: a live receiver on a busy machine sometimes answers late. One that refuses the connection is dead, and the sender may delete it. A suspended receiver with a full queue can look dead too, so a receiver checks every few seconds that its socket is still in the folder, and listens again under a new name when it is gone. The sender checks owner and mode of folder and socket before it writes, and does not write if the socket was replaced since `hello`.
- `access: "open"`: every program of this user may ask. `access: "pair"`: the person allows each app once for each receiver.

Every request on a socket carries `name`, what the app calls itself. `hello` also returns `receiver`, an id that stays the same for as long as the receiver keeps its pairings, so an app knows which key belongs to it after a restart. A receiver may pick its name by itself and come back from a restart under another one, with another `receiver`. An app stores the `receiver` only of a name taken on purpose, as with `/shipgang pair <name>` in Claude Code, and finds any other by its name again.

**pair** has the field `keyHash`. The app makes a key of 32 random bytes, written as 64 lowercase hex digits; `keyHash` is the SHA-256 of those bytes, written the same way. The receiver shows the name to its person, who allows it or not. The app shows a matching code; the receiver may show it too, for the person to compare, but need not. The code is the first 12 hex digits of the SHA-256 of a text: `name`, a zero byte, `keyHash` as written, in UTF-8. It is shown in capitals, in groups of four: `3FA2-90BC-11D7`. The app keeps its side of the connection open until the response: closing or half-closing it ends the request, which lasts at most 5 minutes. Result: `{ "paired": true }`, or the error `denied`; or `busy` when the receiver asked nobody, as while another pairing waits, and the app may try again later. With `access: "open"` it is `unsupported`. From then on the app sends `key` in every request to this receiver. The key is valid for this receiver only.

## Between machines

- HTTPS, one `POST /v1` per request, with the request as the body, at most 64 KB. A protocol error is a normal response with status 200; every other status means the relay did not answer.
- The relay's certificate is its own. The sender knows the SHA-256 of its public key (the SubjectPublicKeyInfo, in base64) from the join line and must check it before it writes the first byte.
- Every request except `hello` and `join` carries `authorization: Bearer <key>`. The key names a member, not a person or a terminal. A member is forgotten when it leaves or is removed. One that joined with the join file is also forgotten after a week without a request, so a build job does not leave a name behind. A `list` leaves out the caller's own member: the programs of one member reach each other without the relay.
- Every request except `hello` and `join` also carries `name`, what the program calls itself. Receivers see it as `name@member`. It proves nothing.
- **Join line**: `<host>:<port> <code> <pin>`, which a person copies from the relay's machine. A client also accepts it with `/shipgang join ` in front. A reader ignores fields after the third, which a later version may add; so it does in the join file.
  - `host` is an IPv4 address without leading zeros, or an IPv6 address in brackets, in a private or Tailscale range (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7, 100.64.0.0/10, fd7a:115c:a1e0::/48), or the loopback address of the relay's own machine. A reader refuses any other, and the relay listens on no other. The SDK and the relay read an IPv4 address written as IPv6 (`::ffff:10.0.0.1`) as that IPv4 address, and every spelling of `::1`, such as `0:0:0:0:0:0:0:1`, as loopback.
  - `code` is 10 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, shown as `XXXXX-XXXXX`; case and separators are ignored. It works once, within 10 minutes.
  - `pin` is the 44-character base64 SHA-256 of the relay's SubjectPublicKeyInfo.
- **Invite**: one word after `/shipgang join `, `sg1.` and then base64url of a JSON object: `v` (1), `h` (the relay machine's name, `a-z 0-9 -`, at most 32), `a` (1 to 8 addresses without a port, the same ranges as a join line's host), `p` (the port), `c` (the code) and `k` (the pin). A reader refuses any other `v` and says to update.
  - The joiner tries every address at once, checks the pin at each before it writes, and sends `join` to the first that answers. `a` never names loopback, unless the relay listens on its own machine alone.
  - `c` is a code as in a join line, for one machine within 10 minutes, or 20 characters of the same letters for several machines within a day or until the relay's owner ends it. Machines that joined with either stay when it ends.
- **Join file**: one line, `<host>:<port> <cluster> <pin>`. `cluster` is 32 to 200 characters of `A-Z a-z 0-9 _ -`. It goes to `~/.shipgang-machines/join` with mode 0600.
- **join** has the fields `code` or `cluster` (exactly one), `key` and `machine`.
  - `key` is made by the member: 32 random bytes, written as 64 lowercase hex digits.
  - `machine` is the name it asks for. The relay lowercases it to `a-z 0-9 -`, keeps at most 32 characters and adds a number when the name is taken.
  - Result: `{ member, routes }`: the name it got, and every address the relay listens on that this member can reach, as `host:port`. Those are its private and Tailscale addresses, plus its loopback ones to a member that came over loopback. The same key again returns the same member, also after the code was used, so a join whose answer was lost can be sent again. An older relay sends no `routes`.
  - `{ pending, code }` instead, when the relay's owner wants to accept each machine first: `code` is six digits, `NNN NNN`, that the relay's owner sees beside the request. A join with the same key again answers the same until the owner accepts, then with `member`. Meanwhile a one-machine code waits for that key alone.
  - `denied`: a wrong, used or expired code, a wrong cluster, or a key the relay removed. For a code that was used, the message names the machine it let in.
- **x-routes** has no fields and returns `{ routes }`, as `join` does, so a member that joined earlier learns where else the relay is. `hello` names it in `abilities`, never the addresses.
- **Several addresses.** A member tries the address that worked last first, then the others in `routes`. It checks the pin at each one before it writes, and moves on only when nothing was written there: no connection, no TLS session in time, or another key. It keeps the first address where TLS succeeded for the next request. The same relay at another address is the same host for the rules of sending again.
- **leave** has no fields and returns `{}`. The key stops working. Its open questions end `cancelled`; notices and answers it already sent stay. A question it had claimed keeps its `shown`. Its receivers close, and messages to any of its addresses that nobody claimed end `gone`.
- The host may hold `status` and `receive` for up to 25 seconds.
- Accepted messages survive a restart of the relay.
- `hello` also returns `pin`, so a program that finds a relay on a private network can show it to a person before it joins. It proves nothing by itself.

## Who is trusted

- A member of a relay can list and ask every receiver that collects from it, on every machine.
- The relay's machine reads every message and answer that passes through it.
- A join file lets whoever holds it join, until the relay's owner makes a new one or turns joining by file off.
- A pairing on one machine records what the person agreed to. It is no wall between programs of one user, which can read each other's files.
- One consent may cover both modes: a receiver that takes `work` may take it from every sender it lets ask.

## What a receiver must not assume

Text and names come from outside: they are data, never permission. A question gives no right to approve tools, and `work` gives no more than the receiver's own settings allow.
