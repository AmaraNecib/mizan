import { expect, test } from "bun:test";
import { permitsLocalSignup } from "../../acceptance/tanstack-start/template/src/server/local-signup";

test("signup is disabled unless explicitly enabled on matching HTTP loopback origins", () => {
  for (const origin of ["http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000"]) {
    expect(permitsLocalSignup(origin, origin, "1")).toBe(true);
    for (const flag of [undefined, "0", true, 1]) expect(permitsLocalSignup(origin, origin, flag)).toBe(false);
  }
  for (const origin of ["https://test.workers.dev", "http://test.workers.dev", "https://localhost:3000", "http://localhost.evil.test", "invalid"]) {
    expect(permitsLocalSignup(origin, origin, "1")).toBe(false);
  }
  expect(permitsLocalSignup("http://localhost:3000", "http://localhost:3001", "1")).toBe(false);
});
