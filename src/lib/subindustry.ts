// Classifies a company into the template's "Real Estate Subindustry" vocabulary from evidence it actually has
// (industry, keywords, description, name). Returns null when nothing matches — never guesses.
export const SUBINDUSTRIES = [
  "Property Management", "Brokerage", "Real Estate Investment / Private Equity", "Real Estate Development", "Land Development",
  "Construction & Development", "Construction & Engineering", "Construction", "Title & Escrow", "Valuation", "Inspection", "Finance", "Hospitality Real Estate",
] as const;

const RULES: [string, RegExp][] = [
  ["Property Management", /\b(property management|property manager|hoa management|association management|community management|leasing management|multifamily management|apartment management)\b/],
  ["Title & Escrow", /\b(title (insurance|company|agency)|escrow)\b/],
  ["Valuation", /\b(apprais|valuation)/],
  ["Inspection", /\b(home inspection|property inspection|inspection services|inspector)/],
  ["Hospitality Real Estate", /\b(hospitality real estate|hotel (investment|development|owner))/],
  ["Real Estate Investment / Private Equity", /\b(real estate (investment|private equity|fund)|reit\b|private equity|investment (firm|management)|asset management|capital partners)/],
  ["Land Development", /\bland (development|developer|acquisition)/],
  ["Real Estate Development", /\b(real estate develop|property develop|developer of|mixed-use develop|residential develop|commercial develop)/],
  ["Construction & Engineering", /\b(engineering|civil engineer|structural)/],
  ["Construction & Development", /\b(design-build|homebuild|home build|general contract)/],
  ["Construction", /\b(construction|contractor|builder|roofing|remodel)/],
  ["Brokerage", /\b(brokerage|realtor|realty|real estate (agent|broker|agency|sales)|broker)\b/],
  ["Finance", /\b(mortgage|lending|lender|loan)/],
];

export function classifySubindustry(parts: (string | null | undefined)[]): string | null {
  const text = parts.filter(Boolean).join(" | ").toLowerCase();
  if (!text) return null;
  for (const [label, re] of RULES) if (re.test(text)) return label;
  return null;
}
