/**
 * Spam signals for the historical member cleanup — specs/behaviors/historical-member-cleanup.md
 * → "Spam signals". Pure, deterministic text rules: no model, no network.
 *
 * The rules are deliberately narrow. A false positive deletes a real
 * volunteer, so a rule fires only on the shape of commercial link spam (an
 * outbound link next to a commercial term, a commercial term as a link's
 * visible text, or a link farm); anything softer is a review flag, not a
 * signal.
 */
import { containsUrl } from '../../src/services/agent-text.js';

/**
 * Hosts that are never "outbound" for a volunteer's profile: code and
 * profile hosts, and Code for Philly's own domains. A subdomain matches its
 * parent (`gist.github.com`, `jane.github.io`).
 */
export const ALLOWED_HOSTS: readonly string[] = [
  'github.com',
  'github.io',
  'gitlab.com',
  'bitbucket.org',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'codeforphilly.org',
];

/**
 * Commercial terms. Matched case-insensitively on word boundaries (a
 * trailing `s` is allowed), over the visible text with link targets removed.
 * Grouped only for the reader; every group counts the same. Ordinary words a
 * volunteer uses about themselves ("game", "play", "shop", "store", "buy",
 * "free", "design", "marketing", "crypto") are left out on purpose.
 */
export const COMMERCIAL_TERMS: Readonly<Record<string, readonly string[]>> = {
  gambling: ['casino', 'betting', 'sportsbook', 'slot machine', 'slot online', 'slot gacor', 'togel', 'judi', 'poker online', 'satta', 'matka', 'lottery', 'jackpot', 'baccarat', 'roulette'],
  adult: ['escort', 'call girl', 'call girls', 'porn', 'xxx', 'hookup', 'sex chat', 'adult dating', 'onlyfans'],
  pharma: ['viagra', 'cialis', 'kamagra', 'pharmacy', 'cbd oil', 'cbd gummies', 'kratom', 'weight loss', 'keto', 'diet pills', 'steroids'],
  finance: ['payday loan', 'personal loan', 'loan', 'forex', 'binary options', 'credit repair', 'casino bonus', 'bitcoin recovery', 'crypto recovery', 'recover lost funds'],
  seo: ['seo', 'backlink', 'link building', 'guest post', 'guest posting', 'buy followers', 'smm panel', 'digital marketing agency', 'marketing agency', 'web design company', 'web development company', 'app development company'],
  commerce: ['discount', 'coupon', 'promo code', 'free shipping', 'best price', 'cheap', 'wholesale', 'replica', 'for sale', 'order now', 'shop now', 'buy now', 'online store', 'leather jacket', 'jacket', 'earring', 'jewelry', 'jewellery', 'furniture', 'mattress', 'handbag', 'sneaker', 'wigs'],
  services: ['cleaning service', 'cleaning company', 'carpet cleaning', 'plumber', 'plumbing', 'roofing', 'locksmith', 'movers', 'packers and movers', 'pest control', 'junk removal', 'towing', 'hvac', 'landscaping', 'rehab center', 'detox', 'essay writing', 'write my essay', 'assignment help', 'homework help', 'dissertation', 'cv writing', 'resume writing', 'write my cv', 'writing service', 'near me', 'car rental', 'limo service', 'visa service', 'immigration consultant', 'airfare', 'cheap flights', 'tour package', 'travel agency'],
  games: ['unblocked', 'io game', 'online game', 'browser game', 'play online', 'play for free', 'free to play'],
};

const ALL_TERMS: readonly string[] = Object.values(COMMERCIAL_TERMS).flat();
const TERM_RES: ReadonlyArray<readonly [string, RegExp]> = ALL_TERMS.map((t) => [
  t,
  new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]+')}s?(?![\\p{L}\\p{N}])`, 'iu'),
]);

/** One link found in a text: where it points and, for markup links, its visible text. */
export interface FoundLink {
  readonly host: string | null;
  readonly anchor: string | null;
}

const MD_LINK = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g;
const HTML_LINK = /<a\b[^>]*?href\s*=\s*["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a\s*>/gi;
const BB_LINK = /\[url=([^\]]+)\]([\s\S]*?)\[\/url\]|\[url\]([\s\S]*?)\[\/url\]/gi;
const SCHEME_OR_WWW = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"'\])]+/gi;
const BARE_DOMAIN = /(?<![\w.@/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?![\w@-])/gi;

/** Lowercased host of `target` without a leading `www.`, or null when it has none. */
export function hostOf(target: string): string | null {
  let t = target.trim();
  if (/^mailto:/i.test(t)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `http://${t.replace(/^\/\//, '')}`;
  try {
    const host = new URL(t).hostname.toLowerCase().replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

/**
 * Every link in `text`: markdown, HTML and BBCode links (with their visible
 * text), then bare URLs and bare domains in what is left. A bare domain
 * counts only when the site's own URL test (`containsUrl`, the purge-reason
 * check) agrees it is one; an email address never yields a host.
 */
export function findLinks(text: string): { links: FoundLink[]; visible: string } {
  const links: FoundLink[] = [];
  let rest = text;
  rest = rest.replace(MD_LINK, (_m, anchor: string, target: string) => {
    links.push({ host: hostOf(target), anchor: anchor.trim() || null });
    return ` ${anchor} `;
  });
  rest = rest.replace(HTML_LINK, (_m, target: string, inner: string) => {
    const anchor = inner.replace(/<[^>]*>/g, '').trim();
    links.push({ host: hostOf(target), anchor: anchor || null });
    return ` ${anchor} `;
  });
  rest = rest.replace(BB_LINK, (_m, target: string | undefined, inner: string | undefined, bare: string | undefined) => {
    const anchor = (inner ?? '').trim();
    links.push({ host: hostOf(target ?? bare ?? ''), anchor: target ? anchor || null : null });
    return target ? ` ${anchor} ` : ' ';
  });
  rest = rest.replace(SCHEME_OR_WWW, (m) => {
    links.push({ host: hostOf(m), anchor: null });
    return ' ';
  });
  rest = rest.replace(BARE_DOMAIN, (m) => {
    if (!containsUrl(m)) return m;
    links.push({ host: hostOf(m), anchor: null });
    return ' ';
  });
  return { links, visible: rest };
}

/** Distinct commercial terms in `text`, in list order. */
export function commercialTerms(text: string): string[] {
  const out: string[] = [];
  for (const [term, re] of TERM_RES) if (re.test(text)) out.push(term);
  return out;
}

function isAllowedHost(host: string): boolean {
  return ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Letters-only tokens of 4+ characters from the person's names and slug. */
export function nameTokens(names: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    for (const t of (n ?? '').toLowerCase().split(/[^a-z]+/)) if (t.length >= 4) out.add(t);
  }
  return [...out];
}

/** Whether `host` (minus its top-level domain) contains one of the person's name tokens. */
export function isOwnNameHost(host: string, tokens: readonly string[]): boolean {
  const labels = host.split('.').slice(0, -1).join('');
  return tokens.some((t) => labels.includes(t));
}

export type LinkKind = 'allowed' | 'own-name' | 'outbound' | 'unknown';

export function classifyHost(host: string | null, tokens: readonly string[]): LinkKind {
  if (!host) return 'unknown';
  if (isAllowedHost(host)) return 'allowed';
  if (isOwnNameHost(host, tokens)) return 'own-name';
  return 'outbound';
}

/** What a text says, for the rules: its links by kind, its terms, its anchors' terms. */
export interface TextFacts {
  readonly outboundHosts: string[];
  readonly ownNameHosts: string[];
  readonly linkCount: number;
  readonly terms: string[];
  readonly anchorTerms: string[];
  /** The largest number of outbound links to one host. */
  readonly maxLinksToOneHost: number;
}

export function textFacts(text: string, tokens: readonly string[], extraTargets: readonly string[] = []): TextFacts {
  const { links, visible } = findLinks(text);
  for (const t of extraTargets) links.push({ host: hostOf(t), anchor: null });
  const outbound: string[] = [];
  const ownName: string[] = [];
  const anchorTerms = new Set<string>();
  for (const l of links) {
    const kind = classifyHost(l.host, tokens);
    if (kind === 'outbound' && l.host) outbound.push(l.host);
    if (kind === 'own-name' && l.host) ownName.push(l.host);
    if (l.anchor && !containsUrl(l.anchor)) for (const t of commercialTerms(l.anchor)) anchorTerms.add(t);
  }
  const perHost = new Map<string, number>();
  for (const h of outbound) perHost.set(h, (perHost.get(h) ?? 0) + 1);
  return {
    outboundHosts: [...new Set(outbound)].sort(),
    ownNameHosts: [...new Set(ownName)].sort(),
    linkCount: links.length,
    terms: commercialTerms(visible),
    anchorTerms: [...anchorTerms],
    maxLinksToOneHost: Math.max(0, ...perHost.values()),
  };
}

/** A rule that fired, with what it saw (terms and hosts; never the text itself). */
export interface SignalHit {
  readonly signal: string;
  readonly terms: string[];
  readonly hosts: string[];
}

/** The bio rules: `bio-keyword-link`, `bio-keyword-anchor`, `bio-link-farm`. */
export function bioSignals(bio: string, tokens: readonly string[]): SignalHit[] {
  const f = textFacts(bio, tokens);
  const hits: SignalHit[] = [];
  if (f.outboundHosts.length > 0 && f.terms.length > 0) {
    hits.push({ signal: 'bio-keyword-link', terms: f.terms, hosts: f.outboundHosts });
  }
  if (f.anchorTerms.length > 0) {
    hits.push({ signal: 'bio-keyword-anchor', terms: f.anchorTerms, hosts: [...f.outboundHosts, ...f.ownNameHosts] });
  }
  if (f.maxLinksToOneHost >= 3) hits.push({ signal: 'bio-link-farm', terms: [], hosts: f.outboundHosts });
  return hits;
}

/**
 * The bio review flags — promotional-looking, but not enough to remove:
 * commercial terms beside the person's own-name site, or two or more terms
 * with no outbound link at all.
 */
export function bioReviewFlags(bio: string, tokens: readonly string[]): string[] {
  const f = textFacts(bio, tokens);
  const flags: string[] = [];
  if (f.terms.length > 0 && f.outboundHosts.length === 0 && f.ownNameHosts.length > 0) flags.push('bio-terms-own-name-site');
  if (f.terms.length >= 2 && f.outboundHosts.length === 0 && f.ownNameHosts.length === 0) flags.push('bio-terms-no-link');
  return flags;
}

/** `<kind>-keyword-link`: an outbound link (in the text or `extraTargets`) and a commercial term. */
export function keywordLinkSignal(
  signal: string,
  text: string,
  tokens: readonly string[],
  extraTargets: readonly string[] = [],
): SignalHit | null {
  const f = textFacts(text, tokens, extraTargets);
  const terms = [...new Set([...f.terms, ...f.anchorTerms])];
  if (f.outboundHosts.length > 0 && terms.length > 0) return { signal, terms, hosts: f.outboundHosts };
  return null;
}

/** `buzz-keyword`: a commercial term in a buzz item's headline or summary (the URL is always there). */
export function buzzSignal(headline: string, summary: string | null | undefined): SignalHit | null {
  const terms = commercialTerms(findLinks(`${headline}\n${summary ?? ''}`).visible);
  return terms.length > 0 ? { signal: 'buzz-keyword', terms, hosts: [] } : null;
}
