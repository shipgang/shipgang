import assert from "node:assert/strict";
import { test } from "node:test";
import { machineName, systemName } from "../sdk/src/machine-name.ts";

test("the Mac's local name wins over DHCP; other hosts use the short DNS name", () => {
  assert.equal(systemName("192.168.1.25", "Máy-Đỏ\n"), "may-do");
  assert.equal(systemName("office.example", "Studio"), "studio");
  assert.equal(systemName("Desk.example.org"), "desk");
  assert.equal(systemName("Desk.local", "localhost"), "desk");
  assert.equal(systemName("Desk.local", "---"), "desk");
  assert.equal(systemName("Desk.local", "192.168.1.25"), "desk");
});

test("address and loopback defaults never become machine names, but explicit names stay", () => {
  for (const host of ["192.168.1.25", "127.0.0.1.", "::1", "fe80::a%en0", "::ffff:192.168.1.25", "localhost", "LOCALHOST.localdomain", ""]) {
    assert.equal(systemName(host), "machine", host);
  }
  assert.equal(machineName("192"), "192");
  assert.equal(machineName("localhost"), "localhost");
});
