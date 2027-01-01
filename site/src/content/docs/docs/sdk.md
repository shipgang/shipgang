---
title: "Ask from your app with the SDK"
description: "Run a local JavaScript example without a model, then change it to ask a paired Claude Code session."
---

Use the ShipGang SDK to ask a question and print the answer. Start with a program that answers itself on macOS or Linux. You don’t need Claude or a model account for this step.

## Install the SDK

Use [Node.js](/docs/install/#what-you-need) and run this in your app’s folder:

```sh
npm install @shipgang/sdk
```

Save this as `echo.mjs`. The option `join: false` keeps the example on this machine.

```js
import { connect } from "@shipgang/sdk";

const app = await connect({ name: "test-runner", join: false });
try {
  await app.receive(question => "You asked: " + question.text);
  const reply = await app.ask("test-runner", "Ready?");
  console.log(reply.state === "answered" ? reply.text : reply);
} finally {
  await app.close();
}
```

Run `node echo.mjs`. It prints `You asked: Ready?`.

## Ask Claude instead

Use [ShipGang in Claude Code](/docs/install/) on the same machine and OS account. Choose a project whose README lists the test command. Make sure `claude` is on the PATH that Claude Code inherits.

1. Replace the `app.receive` and `const reply` lines in `echo.mjs` with this line:

   ```js wrap
     const reply = await app.ask("checkout", "Which command runs the tests? Quote the README.");
   ```

2. With [Local sharing off](/docs/apps/#stop-or-revoke-access), enter `/shipgang pair checkout` in Claude Code.
3. Run `node echo.mjs` again. For a new pairing, the SDK prints a code.
4. Check the request from **test-runner** in Claude Code. [Allow the app](/docs/apps/#pair-one-app) if you trust it to request work in later sessions too. This can cost money.

The program prints Claude’s reply or the outcome if it got no answer.

## Keep a contact

Use a [saved name](/docs/apps/#use-the-same-name-again) if the app needs to reach the same role across sessions. For automatic names, look up the contact again with `app.list()`.

See the [SDK README on npm](https://www.npmjs.com/package/@shipgang/sdk#readme) for contact IDs, outcomes, errors and options, including how to receive questions, let an app request work and reach [another machine](/docs/relay/). To write a client in another language, read the [protocol](https://github.com/shipgang/shipgang/blob/main/sdk/PROTOCOL.md).
