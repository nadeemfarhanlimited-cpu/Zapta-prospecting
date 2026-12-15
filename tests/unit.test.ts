import { describe, expect, it } from "vitest";
import { normDomain, normEmail, normLinkedIn, normPhone, normState, normCountry, headcountBucket, clean, normCompanyName, normTitle, jobLevelFromSeniority } from "@/lib/normalize";
import { qualifyCompany, qualifyContact, termMatches } from "@/lib/qualify";
import { blankFilters, coerceFilters, validateForRun } from "@/lib/icp/schema";
import { diffFilters } from "@/lib/icp/diff";
import { buildCsv, EXPORT_HEADERS, type ExportRecord } from "@/lib/csv/export";
import { companySearchParams, peopleSearchPasses } from "@/lib/providers/apollo";
import { classifySubindustry } from "@/lib/subindustry";
import { employeesFromText, fromImportRow, headerMap } from "@/lib/mappers";
import { mergeFields } from "@/lib/store";

describe("normalize", () => {
  it("cleans placeholders", () => {
    for (const v of ["NA ", "No data found", "--", "<br>", "  "]) expect(clean(v)).toBeNull();
    expect(clean("  Real   Estate ")).toBe("Real Estate");
  });
  it("emails/domains", () => {
    expect(normEmail(" John@Lennar.COM ")).toBe("john@lennar.com");
    expect(normEmail("not-an-email")).toBeNull();
    expect(normDomain("https://www.Appealally.com/about")).toBe("appealally.com");
    expect(normDomain("https://beacons.ai/sublema")).toBeNull();
    expect(normDomain("NA ")).toBeNull();
  });
  it("linkedin", () => {
    expect(normLinkedIn("linkedin.com/in/Clayton-Feustel/")).toBe("https://www.linkedin.com/in/clayton-feustel");
    expect(normLinkedIn("https://www.linkedin.com/in/ACwAAAcPttABTwSe46e53u5vbgjOllzAfT9IEag")).toBe("https://www.linkedin.com/in/ACwAAAcPttABTwSe46e53u5vbgjOllzAfT9IEag");
  });
  it("phones", () => {
    expect(normPhone("18189535300")).toBe("(818) 953-5300");
    expect(normPhone("(212) 652-6400")).toBe("(212) 652-6400");
    expect(normPhone("1.23E+10")).toBeNull();
    expect(normPhone("+1 512-327-3070 ext 12")).toBe("(512) 327-3070 x12");
  });
  it("locations", () => {
    expect(normState("TX")).toBe("Texas");
    expect(normState("Idaho-")).toBe("Idaho");
    expect(normCountry("USA")).toBe("United States");
  });
  it("misc", () => {
    expect(headcountBucket(35)).toBe("11-50-Emp");
    expect(headcountBucket(null)).toBe("");
    expect(normCompanyName("Lennar Corporation, Inc.")).toBe("lennar");
    expect(normTitle("REGIONAL PROPERTY MANAGER")).toBe("Regional Property Manager");
    expect(jobLevelFromSeniority("c_suite")).toBe("Chief X Officer (CxO)");
  });
});

const austin = coerceFilters({
  industries: { required: ["Property Management"] },
  company_keywords: { required: ["property management"] },
  countries: { required: ["United States"] }, states: { required: ["Texas"] }, cities: { required: ["Austin"] },
  employee_range: { min: 11, max: 200, state: "required" },
  titles: { required: ["Property Manager", "Regional Property Manager"], excluded: ["Assistant"] },
  seniorities: { required: ["director"] },
  hiring_signals: { job_titles: ["Property Manager"], state: "preferred" },
  excluded_company_types: ["recruitment agency"],
});

describe("ICP filters", () => {
  it("validates", () => {
    expect(validateForRun(blankFilters()).length).toBeGreaterThan(0);
    expect(validateForRun(austin)).toEqual([]);
  });
  it("coerces partial Claude output and dedupes", () => {
    const f = coerceFilters({ titles: { required: ["CEO", "ceo", " CEO "] } });
    expect(f.titles.required).toEqual(["CEO"]);
    expect(f.email_policy.allowed_statuses).toEqual(["valid"]);
  });
  it("diffs", () => {
    const b = structuredClone(austin);
    b.employee_range.min = 50; b.employee_range.max = 500;
    b.excluded_company_types.push("staffing");
    const d = diffFilters(austin, b);
    expect(d).toContainEqual({ path: "employee_range.min", kind: "changed", before: 11, after: 50 });
    expect(d).toContainEqual({ path: "excluded_company_types", kind: "added", after: "staffing" });
  });
  it("maps to Apollo params without sending preferred criteria", () => {
    const p = companySearchParams(austin, 1);
    expect(p.organization_locations).toEqual(["Austin, Texas, United States"]);
    expect(p.organization_num_employees_ranges).toEqual(["11,200"]);
    expect(p.q_organization_job_titles).toBeUndefined(); // hiring only preferred
    expect(p.q_not_organization_keyword_tags).toContain("recruitment agency");
    expect(peopleSearchPasses(austin)).toHaveLength(2); // titles OR seniority
  });
});

const company = { name: "Acme Property Management", industry: "Real Estate", subindustry: "Property Management", keywords: ["property management", "multifamily"], description: null, employee_count: 45, hq_city: "Austin", hq_state: "Texas", hq_country: "United States", hiring: null };

describe("qualification (4-state)", () => {
  it("passes a matching company", () => expect(qualifyCompany(company, austin).decision).toBe("pass"));
  it("rejects out-of-range headcount", () => {
    const d = qualifyCompany({ ...company, employee_count: 900 }, austin);
    expect(d.decision).toBe("reject");
    expect(d.reasons[0]).toMatch(/employees/);
  });
  it("sends unknown headcount to review — never silently passes", () => {
    expect(qualifyCompany({ ...company, employee_count: null }, austin).decision).toBe("review");
  });
  it("excludes company types", () => {
    expect(qualifyCompany({ ...company, name: "Austin Recruiting Agencies", keywords: ["property management", "recruiting agency"] }, austin).decision).toBe("reject");
  });
  it("hiring preferred adds score", () => {
    const d = qualifyCompany({ ...company, hiring: [{ title: "Senior Property Manager", posted_at: new Date().toISOString(), is_active: true }] }, austin);
    expect(d.decision).toBe("pass"); expect(d.score).toBeGreaterThanOrEqual(2);
  });
  const contact = { title: "Regional Property Manager", seniority: "manager", department: "Operations", city: "Austin", state: "Texas", country: "United States", fields: { email: "a@acme.com" }, email_status: "valid", suppressed: null, company_decision: "pass" as const };
  it("contact passes", () => expect(qualifyContact(contact, austin).decision).toBe("pass"));
  it("seniority path passes (title OR seniority)", () => expect(qualifyContact({ ...contact, title: "Director of Operations", seniority: "director" }, austin).decision).toBe("pass"));
  it("excluded title rejects", () => expect(qualifyContact({ ...contact, title: "Assistant Property Manager" }, austin).decision).toBe("reject"));
  it("unverified email → review", () => expect(qualifyContact({ ...contact, email_status: "unverified" }, austin).decision).toBe("review"));
  it("invalid email → reject", () => expect(qualifyContact({ ...contact, email_status: "invalid" }, austin).decision).toBe("reject"));
  it("missing email → reject", () => expect(qualifyContact({ ...contact, fields: { email: null } }, austin).decision).toBe("reject"));
  it("suppressed → reject", () => expect(qualifyContact({ ...contact, suppressed: "suppressed domain acme.com" }, austin).decision).toBe("reject"));
  it("stems", () => expect(termMatches("recruitment agency", "Recruiting Agencies Inc")).toBe(true));
});

describe("subindustry + import mapping", () => {
  it("classifies only on evidence", () => {
    expect(classifySubindustry(["Real Estate", "property management, leasing"])).toBe("Property Management");
    expect(classifySubindustry(["Software"])).toBeNull();
  });
  it("employees from text", () => {
    expect(employeesFromText("11-50-Emp")).toBe(31);
    expect(employeesFromText("Tier 1")).toBeNull();
  });
  it("maps template-format rows (historical file)", () => {
    const headers = [...EXPORT_HEADERS];
    const m = headerMap(headers);
    expect(m.linkedin).toBe("lInked in"); expect(m.company_phone).toBe("Company Contact"); expect(m.phone).toBe("Contact");
    const row = Object.fromEntries(headers.map((h) => [h, ""])) as Record<string, string>;
    Object.assign(row, { "First Name": "Brad", "Last Name": "Korb", Title: "Real Estate Broker/Owner", Email: "brad@bradkorb.com", Website: "bradkorb.com", Company: "The Brad Korb Real Estate Group", Contact: "18189535300", Location: "Burbank, California, United States", Industry: "Real Estate", "Real Estate Subindustry": "Brokerage", companyDescription: "Sales", "Emp_Head-Count": "11-50-Emp", Country: "USA", State: "California" });
    const { contact, company } = fromImportRow(row, m);
    expect(contact).toMatchObject({ first_name: "Brad", email: "brad@bradkorb.com", phone: "(818) 953-5300", city: "Burbank", state: "California", country: "United States", seniority: "owner" });
    expect(company).toMatchObject({ domain: "bradkorb.com", subindustry: "Brokerage", description: null, employee_count: 31 });
  });
});

describe("merge policy", () => {
  it("fills blanks, never overwrites with empty, respects source rank", () => {
    const existing = { title: "CEO", phone: null, headline: "Founder" };
    const prov = { title: { source: "apollo", at: "" }, headline: { source: "import", at: "" } };
    const { updates } = mergeFields(existing, { title: "Owner", phone: "(512) 111-2222", headline: "Founder & CEO" }, prov, "growme");
    expect(updates).toEqual({ phone: "(512) 111-2222", headline: "Founder & CEO" }); // growme(60) > import(50), < apollo(80)
  });
});

describe("CSV export", () => {
  const rec: ExportRecord = {
    contact_id: "1", first_name: "Jane", last_name: "O'Neil, Jr", title: "=HYPERLINK(evil)", job_level: "Director", email: "jane@acme.com", email_normalized: "jane@acme.com",
    phone: "+44 20 7946 0958", linkedin_url: "https://www.linkedin.com/in/jane", city: "Austin", state: "Texas", country: "United States", headline: 'Says "hi"', summary: null,
    department: "Operations", usage_status: "Unused", data_source: "apollo", company_name: "Acme PM", company_domain: "acme.com", company_phone: "(512) 555-0100",
    company_industry: "Real Estate", company_subindustry: "Property Management", company_description: "Line1\nLine2", company_employee_count: 45,
  };
  it("has the exact 23 headers in order", () => {
    const { csv } = buildCsv([rec]);
    const first = csv.replace(/^﻿/, "").split("\r\n")[0];
    expect(first).toBe("First Name,Last Name,Title,jobLevel,Email,Website,Company,Contact,Company Contact,lInked in,Location,Industry,Real Estate Subindustry,summary,headline,department,companyDescription,Country,Tier,Emp_Head-Count,Status,Data source,State");
    expect(EXPORT_HEADERS).toHaveLength(23);
  });
  it("quotes, neutralizes formulas, dedupes, leaves unknowns blank", () => {
    const { csv, rows, duplicatesRemoved } = buildCsv([rec, rec], { tier: "Owner Level" });
    expect(rows).toBe(1); expect(duplicatesRemoved).toBe(1);
    const line = csv.split("\r\n")[1];
    expect(line).toContain(`"O'Neil, Jr"`); expect(line).toContain("'=HYPERLINK(evil)"); expect(line).toContain(`"Says ""hi"""`);
    expect(line).toContain("+44 20 7946 0958"); expect(line).toContain("Line1 Line2"); expect(line).toContain("Austin, Texas, United States");
    expect(line).toContain(",USA,Owner Level,11-50-Emp,Unused,Apollo,Texas");
    expect(line).not.toMatch(/No data found|NA/);
  });
});

describe("country/state equivalence", () => {
  it("treats United States Of America as United States", () => {
    const f = coerceFilters({ industries: { required: ["Property Management"] }, countries: { required: ["United States Of America"] }, states: { required: ["TX"] }, titles: { required: ["CEO"] } });
    expect(qualifyCompany({ ...company, employee_count: 45 }, f).decision).toBe("pass");
    expect(companySearchParams(f, 1).organization_locations).toEqual(["Texas, United States"]);
  });
});

describe("SmartProspect", async () => {
  const { spSearchBody, parseHeadcount, requiredContactLocations } = await import("@/lib/providers/smartprospect-params");
  const { companyFromSmartProspect, contactFromSmartProspect } = await import("@/lib/mappers");
  it("parses headcount ranges", () => {
    expect(parseHeadcount("25 - 100")).toEqual({ min: 25, max: 100 });
    expect(parseHeadcount("1K - 10K")).toEqual({ min: 1000, max: 10000 });
    expect(parseHeadcount("10K+")).toEqual({ min: 10000, max: null });
    expect(parseHeadcount("")).toEqual({ min: null, max: null });
  });
  it("builds a broad free search; seniorities become title keywords", () => {
    const b = spSearchBody(austin, 100);
    expect(b.title).toEqual(expect.arrayContaining(["Property Manager", "Director"]));
    expect(b.country).toEqual(["United States"]);
    expect(b.city).toEqual(["Austin"]);
    expect(b.companyIndustry).toEqual(["Property Management"]);
    expect(requiredContactLocations(austin)).toEqual(["Austin"]);
  });
  it("range-aware headcount: inside pass, outside reject, straddle review", () => {
    const base = { ...company, employee_count: null };
    expect(qualifyCompany({ ...base, employee_min: 25, employee_max: 100 }, austin, { hqLocationFromContact: true }).decision).toBe("pass");
    expect(qualifyCompany({ ...base, employee_min: 1000, employee_max: 10000 }, austin, { hqLocationFromContact: true }).decision).toBe("reject");
    expect(qualifyCompany({ ...base, employee_min: 100, employee_max: 250 }, austin, { hqLocationFromContact: true }).decision).toBe("review");
  });
  it("maps SP records without guessing HQ or trusting search emails", () => {
    const rec = { id: "x", firstName: "JANE", lastName: "doe", title: "regional property manager", level: "Manager-Level", company: { name: "Acme PM", website: "acmepm.com" }, industry: "real estate", subIndustry: "Property Management", companyHeadCount: "25 - 100", country: "United States", state: "TX", city: "Austin", email: "masked@x.com", linkedin: "linkedin.com/in/jane-doe" };
    expect(companyFromSmartProspect(rec)).toMatchObject({ domain: "acmepm.com", employee_min: 25, employee_max: 100, hq_city: null, subindustry: "Property Management" });
    const c = contactFromSmartProspect(rec, { email_id: "Jane@AcmePM.com" });
    expect(c).toMatchObject({ first_name: "Jane", last_name: "Doe", email: "jane@acmepm.com", state: "Texas", seniority: "manager", linkedin_url: "https://www.linkedin.com/in/jane-doe" });
    expect(contactFromSmartProspect(rec, null).email).toBeNull();
  });
});

describe("extraction agent helpers", () => {
  it("recommends by complete records (name, title, email, personal phone, company, website)", async () => {
    const { scoreSource } = await import("@/lib/agent/recommend");
    const row = (o: Record<string, string>) => ({ name: "Ann Lee", title: "t", seniority: "", company: "c", domain: "", city: "", state: "", country: "", industry: "", headcount: "", linkedin: "", email: "", email_status: "", origin: "", ...o });
    const sp = scoreSource({ source: "smartprospect", total: 20000, rows: Array(100).fill(row({ domain: "x.com" })) }, true);
    const inst = scoreSource({ source: "instantly", total: 306, rows: Array(50).fill(row({ domain: "x.com" })) }, true);
    const db = scoreSource({ source: "database", total: 300, rows: Array(100).fill(row({ domain: "x.com", email: "a@x.com", phone: "+1 555" })) }, false);
    const blocked = scoreSource({ source: "apollo", total: null, rows: [], error: "plan", blocked: true });
    expect(sp.fields.phone.how).toBe("none");        // SmartProspect has no personal phones → never complete
    expect(sp.expectedComplete).toBe(0);
    expect(inst.fields.phone.how).toBe("unknown");   // left out of the estimate until a real run
    expect(inst.expectedComplete).toBe(153);         // email via credits at half weight
    expect(db.readiness).toBe(100);
    expect(db.expectedComplete).toBe(300);
    expect(blocked.score).toBe(0);
    const hist = scoreSource({ source: "instantly", total: 1000, rows: Array(50).fill(row({ domain: "x.com" })) }, true, { runs: 2, records: 200, completePct: 22 });
    expect(hist.readiness).toBe(22);
  });
  it("picks every field a provider sends, whatever it's called", async () => {
    const { pickFields } = await import("@/lib/agent/fields");
    // Instantly SuperSearch preview shape (real keys seen in production)
    const p = pickFields({ firstName: "Tiffany", lastName: "Ng", fullName: "Tiffany Ng", jobTitle: "Property Manager", companyName: "Darwin Homes", companyDomain: "darwinhomes.com", linkedIn: "linkedin.com/in/tng", location: "Austin, Texas, United States", companyId: "x", isOwned: false });
    expect(p).toMatchObject({ first_name: "Tiffany", last_name: "Ng", title: "Property Manager", company: "Darwin Homes", domain: "darwinhomes.com", linkedin: "linkedin.com/in/tng", city: "Austin", state: "Texas", country: "United States" });
    // nested / alternative spellings
    const q = pickFields({ email: "a@b.com", payload: { mobile_phone: "+1 512 555 0100", website: "https://b.com" }, company: { name: "B Co", phone: "+1 512 555 0199" } });
    expect(q).toMatchObject({ email: "a@b.com", phone: "+1 512 555 0100", company_phone: "+1 512 555 0199", company: "B Co", domain: "https://b.com" });
  });
  it("cleans loose provider locations", async () => {
    const { cleanLocation } = await import("@/lib/agent/run");
    const { coerceFilters } = await import("@/lib/icp/schema");
    const f = coerceFilters({ cities: { required: ["Austin"] }, states: { required: ["Texas"] } });
    expect(cleanLocation("Austin, Texas Metropolitan Area", null, f)).toEqual({ city: "Austin", state: "Texas" });
    expect(cleanLocation("Greater Austin", "TX", f)).toEqual({ city: "Austin", state: "Texas" });
    expect(cleanLocation("Dallas", "Texas", f)).toEqual({ city: "Dallas", state: "Texas" });
  });
  it("reads Growme facts by key name and flattens webhook payloads", async () => {
    const { growmeFacts } = await import("@/lib/providers/growme");
    expect(growmeFacts({ state: true, data: { company: { Domain: "acme.com", phone_number: "+1 555", industry: "Real Estate" }, contacts: [{ email: "a@acme.com" }] } }))
      .toMatchObject({ domain: "acme.com", phone: "+1 555", industry: "Real Estate", emails: ["a@acme.com"] });
    const { hookRows } = await import("@/lib/growme-hook");
    expect(hookRows([{ first_name: "A", company: { name: "Acme" } }])).toEqual([{ "first name": "A", "company name": "Acme" }]);
    expect(hookRows({ leads: [{ email: "x@y.com" }, { email: "z@y.com" }] })).toHaveLength(2);
  });
});

describe("run export with verification columns", () => {
  const base = { contact_id: "1", first_name: "Ann", last_name: "Lee", title: "Owner", job_level: null, email: "ann@acme.com", email_normalized: "ann@acme.com", phone: null, linkedin_url: null,
    city: null, state: null, country: null, headline: null, summary: null, department: null, usage_status: "Unused", data_source: "apollo",
    company_name: "Acme", company_domain: "acme.com", company_phone: null, company_industry: null, company_subindustry: null, company_description: null, company_employee_count: null } as ExportRecord;
  it("appends Email Status and Verified At after the 23 standard columns", () => {
    const { csv } = buildCsv([{ ...base, email_status: "valid", email_verified_at: "2026-12-15T10:00:00Z" }], { bom: false, verification: true });
    const [head, row] = csv.trim().split("\r\n");
    expect(head.split(",").slice(-2)).toEqual(["Email Status", "Verified At"]);
    expect(head.split(",")).toHaveLength(25);
    expect(row.split(",").slice(-2)).toEqual(["Valid", "2026-12-15"]);
  });
  it("keeps the 23 columns when verification is off", () => {
    const { csv } = buildCsv([base], { bom: false });
    expect(csv.split("\r\n")[0].split(",")).toHaveLength(23);
  });
});
