import { promises as dns } from "dns";

// Free built-in check (no API key, no credits): format, whether the domain can receive mail, throwaway domains.
// It can only rule an address OUT. A pass means "worth paying to verify", never "valid".

const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "10minutemail.net", "tempmail.com", "temp-mail.org",
  "temp-mail.io", "yopmail.com", "yopmail.net", "trashmail.com", "getnada.com", "nada.email", "dispostable.com", "maildrop.cc", "throwawaymail.com",
  "fakeinbox.com", "mailnesia.com", "mintemail.com", "mohmal.com", "emailondeck.com", "tempinbox.com", "spamgourmet.com", "mytemp.email",
  "tempmailo.com", "burnermail.io", "moakt.com", "tmail.ws", "inboxkitten.com", "mailpoof.com", "33mail.com", "spambox.us", "trashmail.de",
]);

const SYNTAX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export type BuiltinResult = { status: "pass" | "invalid" | "disposable"; reason: string };

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), ms))]);

const domainCache = new Map<string, { ok: boolean | null; reason: string }>();

/** "No such domain" is only believed when DNS answers for a domain that certainly exists, so a broken resolver never marks real emails invalid. */
let dnsHealthy: { ok: boolean; at: number } | null = null;
async function dnsWorks() {
  if (dnsHealthy && Date.now() - dnsHealthy.at < 5 * 60_000) return dnsHealthy.ok;
  let ok = false;
  try { ok = (await withTimeout(dns.resolveMx("gmail.com"), 5_000)).length > 0; } catch { ok = false; }
  dnsHealthy = { ok, at: Date.now() };
  return ok;
}

/** true = can receive mail, false = cannot (no such domain / no mail servers), null = DNS couldn't tell (treated as a pass). */
async function domainReceivesMail(domain: string): Promise<{ ok: boolean | null; reason: string }> {
  if (domainCache.has(domain)) return domainCache.get(domain)!;
  let out: { ok: boolean | null; reason: string };
  try {
    const mx = await withTimeout(dns.resolveMx(domain), 5_000);
    out = mx.some((m) => m.exchange && m.exchange !== ".") ? { ok: true, reason: "mail servers found" } : { ok: false, reason: "domain says it accepts no email (null MX)" };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ENOTFOUND") out = { ok: false, reason: "domain does not exist" };
    else if (code === "ENODATA") {
      // No MX record: mail falls back to the domain's own address, if it has one.
      try { await withTimeout(dns.resolve4(domain), 5_000); out = { ok: true, reason: "no MX, but the domain has an address" }; }
      catch (e2) { const c2 = (e2 as { code?: string }).code; out = c2 === "ENODATA" || c2 === "ENOTFOUND" ? { ok: false, reason: "domain has no mail servers" } : { ok: null, reason: "DNS lookup inconclusive" }; }
    } else out = { ok: null, reason: "DNS lookup inconclusive" };
  }
  if (out.ok === false && !(await dnsWorks())) out = { ok: null, reason: "DNS unavailable; domain not checked" };
  if (out.ok !== null) domainCache.set(domain, out);
  return out;
}

export async function builtinCheck(email: string): Promise<BuiltinResult> {
  const e = email.trim().toLowerCase();
  if (e.length > 254 || !SYNTAX.test(e) || e.includes("..") || e.startsWith(".") || e.split("@")[0].endsWith(".")) return { status: "invalid", reason: "not a well-formed email address" };
  const domain = e.split("@")[1];
  if (DISPOSABLE.has(domain)) return { status: "disposable", reason: "throwaway email domain" };
  const d = await domainReceivesMail(domain);
  if (d.ok === false) return { status: "invalid", reason: d.reason };
  return { status: "pass", reason: d.reason };
}

/** Tests only. */
export function _resetEmailCheckCache() { domainCache.clear(); dnsHealthy = null; }
