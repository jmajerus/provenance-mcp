/**
 * Some models.dev names end in the date of a build: "DeepSeek V4.1 Flash 1214", "GPT-4o (2024-11-20)". The catalog
 * keeps one entry for each version, so the sync ignores the build and the lists show it as an annotation.
 * Credits don't use this.
 */
const BUILD = /^(.*?\d.*?)(?:[ -]+(\d{4}-\d{2}-\d{2}|\d{8}|\d{6}|\d{4})| *\((\d{4}-\d{2}-\d{2}|\d{8}|\d{6}|\d{4})\))$/;

const day = (month: string, date: string) => +month >= 1 && +month <= 12 && +date >= 1 && +date <= 31;
const recent = (year: string) => +year >= 2022 && +year < 2040;
/** MMDD, YYMM, YYMMDD, YYYYMM or YYYYMMDD. Other numbers, such as a context size, are part of the name. */
function isDate(digits: string): boolean {
  const [a, b, c, d] = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6), digits.slice(6)];
  if (digits.length === 4) return day(a, b) || (recent(`20${a}`) && day(b, '1'));
  if (digits.length === 6) return (recent(`20${a}`) && day(b, c)) || (recent(a + b) && day(c, '1'));
  return recent(a + b) && day(c, d);
}

/** Needs a number before the build, so "Devstral 2512", whose only version is a date, stays whole. */
export function splitBuild(name: string): { version: string; build: string | null } {
  const [, version, plain, bracketed] = BUILD.exec(name.trim()) ?? [];
  const build = plain ?? bracketed;
  return build && isDate(build.replaceAll('-', '')) ? { version, build } : { version: name.trim(), build: null };
}

/** The build models.dev now gives for an entry's model, unless the entry's own label says it. */
export function currentBuild(label: string, modelName: string | null | undefined): string | null {
  const build = modelName ? splitBuild(modelName).build : null;
  return build && build !== splitBuild(label).build ? build : null;
}
