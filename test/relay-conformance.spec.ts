import { conformance } from "../sdk/test/conformance.ts";
import { relayFixture } from "./machines-relay-fixture.ts";

conformance("relay", relayFixture, { inbox: true });
