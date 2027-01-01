import { connect } from "@shipgang/sdk";

const gang = await connect({ name: "first-example" });
await gang.receive(async question => "You asked: " + question.text);
const outcome = await gang.ask("first-example", "What is 6 times 7?");
console.log(outcome.state === "answered" ? "Answer: " + outcome.text : outcome);
await gang.close();
