import { connect } from "@shipgang/sdk";

const gang = await connect({ name: "ask-example" });
const outcome = await gang.ask("answer-example", "What is 6 times 7?");

if (outcome.state === "answered") console.log("Answer: " + outcome.text);
else if (outcome.state === "ended") console.log("No answer: " + outcome.reason + ", shown: " + outcome.shown);
else console.log("Unknown: " + outcome.message);
