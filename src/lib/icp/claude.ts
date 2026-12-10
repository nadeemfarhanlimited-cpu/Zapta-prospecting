import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { IcpFilters, coerceFilters, SENIORITIES } from "./schema";
import { getSecret, providerReady } from "../integrations";
import { q } from "../db";
import { recordUsage } from "../providers/http";

const MODEL = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5";

const SYSTEM = `You convert B2B Ideal Customer Profile requests into structured search filters for a prospecting system that queries Apollo.

Rules:
- Only encode what the user actually asked for. Do not add criteria they did not state or clearly imply.
- Put hard constraints in "required", nice-to-haves ("prioritize", "ideally", "bonus") in "preferred", and anything to avoid in "excluded".
- Locations: countries as full names (e.g. "United States"), states as full names ("Texas"), cities as names ("Austin"). A company location in the request is the company HQ unless the user says the people must be located there; only then use contact_locations.
- employee_range: integers. "11–200 employees" → min 11, max 200, state "required". If no size is given, leave min/max null.
- titles: expand each requested role into the common title variants a database would hold (e.g. "property managers" → "Property Manager", "Senior Property Manager"). Put the user's own phrasing first. "Other decision makers" may map to seniorities rather than invented titles.
- seniorities must use only: ${SENIORITIES.join(", ")}.
- industries: human-readable industry names (e.g. "Real Estate", "Property Management"); company_keywords: short keyword tags a company profile would contain (e.g. "property management", "multifamily").
- hiring_signals.state: "required" if the user demands active hiring, "preferred" if they say prioritize, otherwise "off". job_titles are the roles being hired for.
- excluded_company_types: company types to avoid (e.g. "recruitment agency", "staffing").
- required_fields defaults to ["email"] unless the user says otherwise. email_policy.allowed_statuses defaults to ["valid"].
- Write a one-sentence "notes" summary of anything ambiguous you had to interpret.`;

function toolSchema() {
  const schema = z.toJSONSchema(IcpFilters, { target: "draft-7", io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema as Anthropic.Tool.InputSchema;
}

async function client() {
  const key = await getSecret("anthropic");
  if (!key) throw new Error("Claude is not configured.");
  return new Anthropic({ apiKey: key });
}

async function viaClaude(userContent: string): Promise<IcpFilters> {
  const c = await client();
  const res = await c.messages.create({
    model: MODEL,
    max_tokens: 4000,
    system: SYSTEM,
    tools: [{ name: "set_icp_filters", description: "Return the complete structured ICP filters.", input_schema: toolSchema() }],
    tool_choice: { type: "tool", name: "set_icp_filters" },
    messages: [{ role: "user", content: userContent }],
  });
  await recordUsage("anthropic", { calls: 1 });
  const block = res.content.find((b) => b.type === "tool_use");
  if (!block || block.type !== "tool_use") throw new Error("Claude did not return filters");
  return coerceFilters(block.input);
}

/* ── GPT and Gemini: same instructions, JSON output validated by the same schema ── */

const JSON_RULES = () => `${SYSTEM}

Return ONLY one JSON object (no prose, no code fences) that matches this JSON Schema exactly. Every list-type criterion is an object with "required", "preferred" and "excluded" arrays.
${JSON.stringify(toolSchema())}`;

function parseJson(text: string): unknown {
  const s = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("The AI did not return JSON filters");
  return JSON.parse(s.slice(a, b + 1));
}

async function aiConfig(p: "openai" | "gemini") {
  const r = await providerReady(p);
  if (!r.ready) throw new Error(`${p} is not configured.`);
  return { key: (await getSecret(p))!, model: typeof r.config.model === "string" && r.config.model.trim() ? r.config.model.trim() : null };
}

async function viaOpenAI(userContent: string): Promise<IcpFilters> {
  const { key, model } = await aiConfig("openai");
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(60_000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: model ?? process.env.OPENAI_MODEL ?? "gpt-4.1-mini", response_format: { type: "json_object" },
      messages: [{ role: "system", content: JSON_RULES() }, { role: "user", content: userContent }] }),
  });
  const body = await res.json().catch(() => ({}));
  await recordUsage("openai", { calls: 1, errors: res.ok ? 0 : 1 });
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}: ${String(body?.error?.message ?? "request failed").slice(0, 240)}`);
  return coerceFilters(parseJson(String(body?.choices?.[0]?.message?.content ?? "")));
}

async function viaGemini(userContent: string): Promise<IcpFilters> {
  const { key, model } = await aiConfig("gemini");
  const m = model ?? process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
    method: "POST", signal: AbortSignal.timeout(60_000),
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: JSON_RULES() }] }, contents: [{ role: "user", parts: [{ text: userContent }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2 } }),
  });
  const body = await res.json().catch(() => ({}));
  await recordUsage("gemini", { calls: 1, errors: res.ok ? 0 : 1 });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${String(body?.error?.message ?? "request failed").slice(0, 240)}`);
  const text = (body?.candidates?.[0]?.content?.parts ?? []).map((x: { text?: string }) => x.text ?? "").join("");
  return coerceFilters(parseJson(text));
}

export type AiProvider = "anthropic" | "openai" | "gemini";
const LABEL: Record<AiProvider, string> = { anthropic: "Claude", openai: "ChatGPT", gemini: "Gemini" };
const RUN: Record<AiProvider, (u: string) => Promise<IcpFilters>> = { anthropic: viaClaude, openai: viaOpenAI, gemini: viaGemini };

/** Configured AI providers, ones that last tested OK first, then Claude → ChatGPT → Gemini. */
async function aiOrder(): Promise<AiProvider[]> {
  const order: AiProvider[] = ["anthropic", "openai", "gemini"];
  const rows = await q<{ provider: string; status: string }>("select provider, status from integrations where provider = any($1)", [order]);
  const st = new Map(rows.map((r) => [r.provider, r.status]));
  const ready: AiProvider[] = [];
  for (const p of order) if ((await providerReady(p)).ready) ready.push(p);
  const rank = (p: AiProvider) => (st.get(p) === "ok" ? 0 : st.get(p) === "error" ? 2 : 1);
  return ready.sort((a, b) => rank(a) - rank(b));
}

/** Runs the request on the best available AI; if one fails (bad key, no credit), tries the next. */
async function callTool(userContent: string, only?: AiProvider): Promise<IcpFilters> {
  const order = only ? [only] : await aiOrder();
  if (!order.length) throw new Error("No AI is set up for ICP interpretation. Add a Claude, ChatGPT or Gemini key in Source Integrations.");
  const errs: string[] = [];
  for (const p of order) {
    try { return await RUN[p](userContent); }
    catch (e) {
      const m = (e as Error).message;
      const why = /401|invalid.*(key|token)|authentication/i.test(m) ? "API key rejected" : /429|quota|credit|billing|insufficient/i.test(m) ? "no credit / quota left" : m.replace(/\(request_id[^)]*\)/, "").slice(0, 160);
      errs.push(`${LABEL[p]}: ${why}`);
    }
  }
  throw new Error(`Couldn't interpret the ICP. ${errs.join(" · ")}. Fix or add a key in Source Integrations (Gemini has a free tier).`);
}

export async function interpretIcp(text: string, only?: AiProvider): Promise<IcpFilters> {
  return callTool(`ICP request:\n"""${text}"""`, only);
}

export async function reviseFilters(current: IcpFilters, instruction: string): Promise<IcpFilters> {
  return callTool(
    `Current filters (JSON):\n${JSON.stringify(current)}\n\nApply this change and return the COMPLETE updated filters. Keep everything the instruction does not mention exactly as it is.\nChange request:\n"""${instruction}"""`,
  );
}
