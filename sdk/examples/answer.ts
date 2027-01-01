import { connect } from "@shipgang/sdk";

const gang = await connect({ name: "answer-example" });

await gang.receive(async question => {
  console.log(question.name + " asks: " + question.text);
  return "You asked: " + question.text;
});

console.log("answer-example is open. Stop it with Ctrl+C.");
