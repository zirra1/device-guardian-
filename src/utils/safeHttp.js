import { lookup as dnsLookup } from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";

// Sends alerts to an address the *user* typed in. That's risky for a
// server: without care, someone could enter http://localhost:5432 or
// http://169.254.169.254 (a cloud server's secret metadata service) and
// make this server send requests inside its own network. This attack is
// called SSRF (server-side request forgery). The defences:
//  * HTTPS on port 443 only, and no user:password@ in the URL;
//  * every address the hostname resolves to must be a public one, checked
//    at connect time (checking earlier lets a DNS trick swap the address
//    between check and use);
//  * redirects are never followed (a public server could redirect inward);
//  * short timeout, small response read, nothing returned but the status.

// Two lists: a BlockList holding IPv6 rules also matches IPv4 addresses
// against some of them (e.g. ::ffff:0:0/96 would block every IPv4 address).
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata services
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
]) blocked4.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 96], // unspecified, loopback, old IPv4-compatible (IPv4-mapped ones are checked as IPv4)
  ["64:ff9b::", 96], // NAT64 (can reach IPv4 private ranges)
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local (private)
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
]) blocked6.addSubnet(net, prefix, "ipv6");

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, "ipv4");
  if (family !== 6) return false;
  // An IPv4 address written as IPv6 (::ffff:127.0.0.1, or ::ffff:7f00:1 as
  // the URL parser writes it) reaches that IPv4 address: check it as one.
  const ip = address.toLowerCase();
  const dotted = ip.match(/^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPublicAddress(dotted[1]);
  const hex = ip.match(/^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const [hi, lo] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
    return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return !blocked6.check(ip, "ipv6");
}

export class UnsafeUrlError extends Error {}

// Checks what can be checked without the network. Used when saving a URL
// (so mistakes show up at once) and again before every send.
export function checkAlertUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("That isn't a valid URL");
  }
  if (url.protocol !== "https:") throw new UnsafeUrlError("The URL must start with https://");
  if (url.username || url.password) throw new UnsafeUrlError("Put no user name or password in the URL");
  if (url.port && url.port !== "443") throw new UnsafeUrlError("Only the standard HTTPS port (443) is allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // Node connects to an IP address in the URL without a DNS lookup, so the
  // lookup check below wouldn't see it: check it here.
  if (isIP(host) && !isPublicAddress(host)) throw new UnsafeUrlError("That address is on a private network");
  if (!isIP(host) && (!host.includes(".") || /\.(local|localhost|internal|lan|home\.arpa)$/i.test(host) || host === "localhost")) {
    throw new UnsafeUrlError("Use a public internet address");
  }
  return url;
}

// A DNS lookup that refuses non-public answers. Node calls it while
// connecting, so the address checked is the address used.
function publicOnlyLookup(hostname, options, callback) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const safe = addresses.filter((a) => isPublicAddress(a.address));
    if (safe.length === 0) {
      return callback(Object.assign(new UnsafeUrlError(`${hostname} points to a private address`), { code: "EPRIVATE" }));
    }
    if (options.all) return callback(null, safe);
    callback(null, safe[0].address, safe[0].family);
  });
}

// POSTs `body` and resolves with the HTTP status. Rejects on network
// errors, unsafe addresses and timeouts.
export function safePost(rawUrl, { headers = {}, body = "" }, { timeoutMs = 8000 } = {}) {
  const url = checkAlertUrl(rawUrl);
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: "POST",
        headers: { "User-Agent": "DeviceGuardian-Alerts", "Content-Length": Buffer.byteLength(body), ...headers },
        lookup: publicOnlyLookup,
        timeout: timeoutMs,
        agent: false, // a fresh connection each time, so no pooled socket skips the lookup
      },
      (res) => {
        // Read (and discard) at most 64 KB, then answer with the status.
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > 64 * 1024) res.destroy();
        });
        res.on("close", () => resolve(res.statusCode));
        res.on("error", () => resolve(res.statusCode));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(body);
  });
}
