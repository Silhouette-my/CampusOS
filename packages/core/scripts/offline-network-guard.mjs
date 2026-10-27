import net from "node:net";
import dgram from "node:dgram";
import dns from "node:dns";
import process from "node:process";
import { URL } from "node:url";

const guardKey = Symbol.for("campusos.fixtureOfflineNetworkGuard");
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export const isFixtureLoopbackHost = (host) =>
  typeof host === "string" && LOOPBACK_HOSTS.has(host.toLowerCase().replace(/^\[|\]$/g, ""));

export const isFixtureLoopbackUrl = (value) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && isFixtureLoopbackHost(url.hostname);
};

const blocked = () => new Error("OFFLINE_FIXTURE_NETWORK_BLOCKED: only loopback development traffic is allowed.");

const socketHost = (args) => {
  const [first, second] = args;
  if (typeof first === "number") return typeof second === "string" ? second : "localhost";
  if (typeof first === "string") return first.startsWith("/") ? null : first;
  if (first && typeof first === "object") {
    if (typeof first.path === "string") return null;
    if (typeof first.host === "string") return first.host;
    if (typeof first.hostname === "string") return first.hostname;
    return "localhost";
  }
  return null;
};

export const installFixtureOfflineNetworkGuard = () => {
  if (globalThis[guardKey]) return () => {};

  const originalFetch = globalThis.fetch;
  const originalConnect = net.Socket.prototype.connect;
  const originalDatagramSend = dgram.Socket.prototype.send;
  const originalDatagramConnect = dgram.Socket.prototype.connect;
  const originalDnsLookup = dns.lookup;
  const originalDnsLookupService = dns.lookupService;
  const originalDns = new Map();
  const originalPromisesDns = new Map();
  const originalPromisesLookup = dns.promises.lookup;
  const originalPromisesLookupService = dns.promises.lookupService;

  globalThis.fetch = (input, init) => {
    const value = typeof input === "string" || input instanceof URL ? input : input.url;
    if (!isFixtureLoopbackUrl(value)) return Promise.reject(blocked());
    return originalFetch(input, init);
  };
  net.Socket.prototype.connect = function (...args) {
    const host = socketHost(args);
    if (host !== null && !isFixtureLoopbackHost(host)) throw blocked();
    return originalConnect.apply(this, args);
  };
  dgram.Socket.prototype.send = function () { throw blocked(); };
  dgram.Socket.prototype.connect = function () { throw blocked(); };
  dns.lookup = function (hostname, ...args) {
    if (isFixtureLoopbackHost(hostname)) return originalDnsLookup.call(this, hostname, ...args);
    const callback = args.at(-1);
    if (typeof callback === "function") {
      process.nextTick(callback, blocked());
      return undefined;
    }
    throw blocked();
  };
  dns.lookupService = function () { throw blocked(); };
  dns.promises.lookup = async function (hostname, ...args) {
    if (!isFixtureLoopbackHost(hostname)) throw blocked();
    return originalPromisesLookup.call(this, hostname, ...args);
  };
  dns.promises.lookupService = async function () { throw blocked(); };
  for (const name of Object.keys(dns)) {
    if (!name.startsWith("resolve") || typeof dns[name] !== "function") continue;
    originalDns.set(name, dns[name]);
    dns[name] = function (...args) {
      const callback = args.at(-1);
      if (typeof callback === "function") {
        process.nextTick(callback, blocked());
        return undefined;
      }
      throw blocked();
    };
    if (typeof dns.promises[name] === "function") {
      originalPromisesDns.set(name, dns.promises[name]);
      dns.promises[name] = async function () { throw blocked(); };
    }
  }

  const restore = () => {
    globalThis.fetch = originalFetch;
    net.Socket.prototype.connect = originalConnect;
    dgram.Socket.prototype.send = originalDatagramSend;
    dgram.Socket.prototype.connect = originalDatagramConnect;
    dns.lookup = originalDnsLookup;
    dns.lookupService = originalDnsLookupService;
    dns.promises.lookup = originalPromisesLookup;
    dns.promises.lookupService = originalPromisesLookupService;
    for (const [name, implementation] of originalDns) dns[name] = implementation;
    for (const [name, implementation] of originalPromisesDns) dns.promises[name] = implementation;
    delete globalThis[guardKey];
  };
  globalThis[guardKey] = restore;
  return restore;
};

if (process.env.CAMPUSOS_FIXTURE_OFFLINE === "1") installFixtureOfflineNetworkGuard();
