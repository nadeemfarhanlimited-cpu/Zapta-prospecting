import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { IcpFilters, coerceFilters, SENIORITIES } from "./schema";
import { getSecret } from "../integrations";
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
  if (!key) throw new Error("Claude is not configured. Add an Anthropic API key in Settings > Integrations.");
  return new Anthropic({ apiKey: key });
}

async function callTool(userContent: string): Promise<IcpFilters> {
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

export async function interpretIcp(text: string): Promise<IcpFilters> {
  return callTool(`ICP request:\n"""${text}"""`);
}

export async function reviseFilters(current: IcpFilters, instruction: string): Promise<IcpFilters> {
  return callTool(
    `Current filters (JSON):\n${JSON.stringify(current)}\n\nApply this change and return the COMPLETE updated filters. Keep everything the instruction does not mention exactly as it is.\nChange request:\n"""${instruction}"""`,
  );
}
