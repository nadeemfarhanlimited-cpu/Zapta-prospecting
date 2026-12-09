// Plain-language explanations of pipeline reasons (shared by job summary and warnings). Pure — safe in client components.
export function explainReason(r: string): { text: string; fix?: "required_fields" | "employees" | "industry" | "location" | "titles" | "limits" | "verify" } {
  const s = r.toLowerCase();
  if (s.startsWith("required field phone")) return { text: "Phone is a required field, but the data source doesn't provide phone numbers", fix: "required_fields" };
  if (s.startsWith("required field linkedin")) return { text: "LinkedIn URL is a required field, but the data source didn't return one", fix: "required_fields" };
  if (s.startsWith("required field")) return { text: `A required field is empty (${r.replace(/required field (\w+).*/i, "$1")})`, fix: "required_fields" };
  if (s.includes("employees")) return { text: "Company size is outside your employee range (or unclear)", fix: "employees" };
  if (s.includes("industry/keywords")) return { text: "Company industry didn't match your required industries/keywords", fix: "industry" };
  if (s.includes("contact location") || s.includes("hq ")) return { text: "Located outside your required location", fix: "location" };
  if (s.includes("role") || s.includes("title")) return { text: "Job title didn't match your required titles", fix: "titles" };
  if (s.includes("over company/contact limits") || s.includes("budget")) return { text: "Your company / contacts-per-company / credit limits were reached", fix: "limits" };
  if (s.includes("company did not qualify") || s.includes("company needs review")) return { text: "Their company didn't pass your company filters" };
  if (s.includes("email verification")) return { text: "Email verification result isn't in your accepted list", fix: "verify" };
  if (s.includes("no email found")) return { text: "No email could be found for them" };
  if (s.includes("no company domain")) return { text: "No company website, so an email can't be looked up" };
  return { text: r };
}

/** Fields that providers never/rarely supply — requiring them rejects (almost) everyone. */
export const UNSUPPORTED_REQUIRED: Record<string, Record<string, string>> = {
  smartprospect: { phone: "SmartProspect doesn't provide phone numbers", linkedin_url: "SmartProspect often has no LinkedIn URL" },
  apollo: { phone: "Apollo only returns phone numbers with paid phone reveal, which this app doesn't request" },
};
