import { describe, expect, it, vi } from "vitest";
import { createHostPolicy, hostHeaderName, viteAllowedHosts } from "../../server/auth/hostPolicy.js";

const quiet = () => undefined;

describe("hostname policy", () => {
  it("always allows names a rebinding attacker cannot control", () => {
    const policy = createHostPolicy({}, "", quiet);
    for (const host of [
      "localhost", "localhost:8787", "LOCALHOST:8787", "app.localhost:5173", "localhost.",
      "127.0.0.1:8787", "127.1:8787", "0x7f.0.0.1", "[::1]:8787", "192.168.1.20:8787", "100.101.102.103",
    ]) expect(policy.allows(host), host).toBe(true);
  });

  it("rejects unknown hostnames, including rebinding-shaped names", () => {
    const policy = createHostPolicy({}, "", quiet);
    for (const host of [
      "attacker.example", "attacker.example:8787", "127.0.0.1.nip.io", "localhost.attacker.example",
      "studio", "studio.tail1234.ts.net",
    ]) expect(policy.allows(host), host).toBe(false);
  });

  it("fails closed on missing, repeated and malformed Host headers", () => {
    const policy = createHostPolicy({ PI_WEB_ALLOWED_HOSTS: "studio" }, "", quiet);
    for (const host of [
      undefined, "", ["studio", "studio"], "studio:", "studio:99999", "studio/x", "user@studio", "studio@attacker.example",
      "attacker.example\\@studio", "studio, attacker.example", "studio attacker.example", "studio#x", "studio?x",
    ]) expect(policy.allows(host as any), String(host)).toBe(false);
    expect(hostHeaderName("Studio.:8787")).toBe("studio");
  });

  it("allows the configured public origin and the machine's own names", () => {
    const policy = createHostPolicy(
      { PI_WEB_AUTH_ORIGIN: "https://Studio.tail1234.ts.net", PI_WEB_AUTH_INTERNAL_ORIGIN: "http://localhost:8787" },
      "devbox.home.arpa",
      quiet,
    );
    expect(policy.allows("studio.tail1234.ts.net")).toBe(true);
    expect(policy.allows("studio.tail1234.ts.net:443")).toBe(true);
    expect(policy.allows("devbox.home.arpa:8787")).toBe(true);
    // MagicDNS and LAN short names are usually the machine name.
    expect(policy.allows("devbox:8787")).toBe(true);
    expect(policy.allows("other.tail1234.ts.net")).toBe(false);
  });

  it("adds explicit names and dot-prefixed domains from PI_WEB_ALLOWED_HOSTS", () => {
    const warn = vi.fn();
    const policy = createHostPolicy({ PI_WEB_ALLOWED_HOSTS: " studio , .tail1234.ts.net,https://bad.example,bad:80, ., *.wild.example" }, "", warn);
    expect(policy.allows("studio:8787")).toBe(true);
    expect(policy.allows("tail1234.ts.net")).toBe(true);
    expect(policy.allows("laptop.tail1234.ts.net")).toBe(true);
    expect(policy.allows("eviltail1234.ts.net")).toBe(false);
    expect(policy.allows("bad.example")).toBe(false);
    expect(policy.allows("x.wild.example")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(viteAllowedHosts(policy)).toEqual(["studio", ".tail1234.ts.net"]);
  });

  it("can be disabled deliberately with an explicit warning", () => {
    const warn = vi.fn();
    const policy = createHostPolicy({ PI_WEB_ALLOWED_HOSTS: "*" }, "", warn);
    expect(policy.allows("attacker.example")).toBe(true);
    expect(viteAllowedHosts(policy)).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("disables hostname checks"));
  });
});
