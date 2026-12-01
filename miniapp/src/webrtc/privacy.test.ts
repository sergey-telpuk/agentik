import { expect, it } from "vitest";
import { privateCandidate, privateSDP } from "./privacy";

it("exposes only the TURN endpoint, never related local addresses or direct candidates", () => {
  const relay = "candidate:1 1 udp 1 203.0.113.1 443 typ relay raddr 192.168.1.23 rport 12345";
  const safe = "candidate:1 1 udp 1 203.0.113.1 443 typ relay raddr 0.0.0.0 rport 0";
  expect(privateCandidate(relay)).toBe(safe);
  for (const kind of ["host", "srflx", "prflx"]) {
    expect(privateCandidate(`candidate:2 1 udp 1 192.168.1.23 12345 typ ${kind}`)).toBeNull();
  }
  expect(privateSDP(`v=0\r\na=candidate:2 1 udp 1 192.168.1.23 12345 typ host\r\na=${relay}\r\n`))
    .toBe(`v=0\r\na=${safe}\r\n`);
});
