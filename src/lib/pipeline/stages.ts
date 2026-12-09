export const STAGES = [
  { key: "icp_interpretation", label: "ICP interpretation" },
  { key: "company_discovery", label: "Company discovery" },
  { key: "company_qualification", label: "Company qualification" },
  { key: "hiring_signals", label: "Hiring signal research" },
  { key: "decision_makers", label: "Decision-maker discovery" },
  { key: "contact_enrichment", label: "Contact enrichment" },
  { key: "normalization", label: "Normalization" },
  { key: "deduplication", label: "Deduplication & storage" },
  { key: "email_verification", label: "Email verification" },
  { key: "qualification", label: "Qualification & QC" },
  { key: "human_review", label: "Human review" },
  { key: "storage_export", label: "Database storage & export" },
] as const;
export type StageKey = (typeof STAGES)[number]["key"];

export type JobOptions = {
  max_companies: number;              // stop discovery after this many companies
  max_contacts_per_company: number;
  max_enrichment_credits: number;     // Apollo credit budget for people enrichment
  enrich_companies: boolean;          // fill missing industry/headcount via Apollo org enrichment (1 credit each)
  search_review_companies: boolean;   // also search people at companies whose required criteria are "unknown"
  verification_ttl_days: number;
  tier_label: string;                 // written to the export "Tier" column
};

export const DEFAULT_OPTIONS: JobOptions = {
  max_companies: 100,
  max_contacts_per_company: 3,
  max_enrichment_credits: 200,
  enrich_companies: true,
  search_review_companies: false,
  verification_ttl_days: 90,
  tier_label: "",
};
