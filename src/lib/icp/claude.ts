import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { IcpFilters, coerceFilters, SENIORITIES } from "./schema";
import { getSecret, providerReady, mergeIntegrationConfig } from "../integrations";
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

/** Model names change often (providers retire them). When the configured/default model is gone, pick a current one and remember it. */
const isModelGone = (status: number, msg: string) => status === 404 || /model.*(not found|no longer available|does not exist|not supported|deprecated)|model_not_found/i.test(msg);
const versionOf = (id: string) => (id.match(/(\d+(?:\.\d+)?)/)?.[1] ?? "0").split(".").map(Number).reduce((a, n, i) => a + n / 100 ** i, 0);

async function pickGeminiModel(key: string, hint?: string): Promise<string> {
  if (hint) return hint;
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${String(body?.error?.message ?? "could not list models")}`);
  const ids = ((body.models ?? []) as { name: string; supportedGenerationMethods?: string[] }[])
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((id) => /^gemini-[\d.]+-flash/.test(id) && !/image|tts|audio|live|thinking|exp|preview|embedding/i.test(id));
  if (!ids.length) throw new Error("Gemini: no usable model found for this key.");
  // Newest version first; at the same version prefer plain flash over flash-lite.
  ids.sort((x, y) => versionOf(y) - versionOf(x) || Number(/lite/.test(x)) - Number(/lite/.test(y)) || x.length - y.length);
  return ids[0];
}

async function pickOpenAIModel(key: string): Promise<string> {
  const res = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}: ${String(body?.error?.message ?? "could not list models")}`);
  const ids = ((body.data ?? []) as { id: string }[]).map((m) => m.id).filter((id) => /^gpt-\d+(\.\d+)?(-mini)?$/.test(id));
  if (!ids.length) throw new Error("OpenAI: no usable GPT model found for this key.");
  ids.sort((x, y) => Number(/mini/.test(y)) - Number(/mini/.test(x)) || versionOf(y) - versionOf(x)); // cheapest current: newest -mini
  return ids[0];
}

async function rememberModel(p: "openai" | "gemini", model: string) {
  await mergeIntegrationConfig(p, { model });
}

async function geminiCall(key: string, model: string, userContent: string) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", signal: AbortSignal.timeout(60_000),
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: JSON_RULES() }] }, contents: [{ role: "user", parts: [{ text: userContent }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2 } }),
  });
  const body = await res.json().catch(() => ({}));
  await recordUsage("gemini", { calls: 1, errors: res.ok ? 0 : 1 });
  return { res, body, msg: String(body?.error?.message ?? "request failed") };
}

async function viaGemini(userContent: string): Promise<IcpFilters> {
  const { key, model } = await aiConfig("gemini");
  let m = model ?? process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
  let r = await geminiCall(key, m, userContent);
  if (!r.res.ok && isModelGone(r.res.status, r.msg)) {
    const suggested = r.msg.match(/use (?:models\/)?(gemini-[\w.-]+)/i)?.[1];
    m = await pickGeminiModel(key, suggested);
    r = await geminiCall(key, m, userContent);
    if (!r.res.ok && suggested) { m = await pickGeminiModel(key); r = await geminiCall(key, m, userContent); }
    if (r.res.ok) await rememberModel("gemini", m);
  }
  if (!r.res.ok) throw new Error(`Gemini HTTP ${r.res.status} (model ${m}): ${r.msg}`);
  const text = (r.body?.candidates?.[0]?.content?.parts ?? []).map((x: { text?: string }) => x.text ?? "").join("");
  return coerceFilters(parseJson(text));
}

async function openaiCall(key: string, model: string, userContent: string) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(60_000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, response_format: { type: "json_object" }, messages: [{ role: "system", content: JSON_RULES() }, { role: "user", content: userContent }] }),
  });
  const body = await res.json().catch(() => ({}));
  await recordUsage("openai", { calls: 1, errors: res.ok ? 0 : 1 });
  return { res, body, msg: String(body?.error?.message ?? "request failed"), code: String(body?.error?.code ?? "") };
}

async function viaOpenAI(userContent: string): Promise<IcpFilters> {
  const { key, model } = await aiConfig("openai");
  let m = model ?? process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
  let r = await openaiCall(key, m, userContent);
  if (!r.res.ok && isModelGone(r.res.status, `${r.code} ${r.msg}`)) {
    m = await pickOpenAIModel(key);
    r = await openaiCall(key, m, userContent);
    if (r.res.ok) await rememberModel("openai", m);
  }
  if (!r.res.ok) throw new Error(`OpenAI HTTP ${r.res.status} (model ${m}): ${r.msg}`);
  return coerceFilters(parseJson(String(r.body?.choices?.[0]?.message?.content ?? "")));
}

function friendlyAiError(label: string, m: string): string {
  if (/HTTP 401|401 |invalid.*(key|token)|authentication|API_KEY_INVALID|API key not valid/i.test(m)) return `${label}: API key rejected. Create a new key and save it`;
  if (/HTTP 429|429 |quota|credit balance|billing|insufficient|RESOURCE_EXHAUSTED/i.test(m)) return `${label}: no credit or quota left on this account`;
  if (/HTTP 403|PERMISSION_DENIED/i.test(m)) return `${label}: this key isn't allowed to use the API (check the project/organization settings)`;
  return `${label}: ${m.replace(/\(request_id[^)]*\)/, "").trim()}`;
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
  if (only) {
    try { return await RUN[only](userContent); }
    catch (e) { throw new Error(friendlyAiError(LABEL[only], (e as Error).message)); }
  }
  const order = await aiOrder();
  if (!order.length) throw new Error("No AI is set up for ICP interpretation. Add a Claude, ChatGPT or Gemini key in Source Integrations.");
  const errs: string[] = [];
  for (const p of order) {
    try { return await RUN[p](userContent); }
    catch (e) { errs.push(friendlyAiError(LABEL[p], (e as Error).message)); }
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
