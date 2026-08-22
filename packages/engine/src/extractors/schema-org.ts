import { normalizeText, type PageDocument } from './parse.ts';

/**
 * Structured data extraction and validation.
 *
 * JSON-LD only. Microdata and RDFa are detected and reported but not parsed —
 * they are a rounding error in modern deployments, and Google's own guidance
 * has recommended JSON-LD for years. Detecting them prevents a false
 * "no structured data" finding on a legacy site.
 */

export interface SchemaBlock {
  /** Index of the <script> tag in document order. */
  index: number;
  raw: string;
  parsed: unknown;
  types: string[];
  valid: boolean;
  errors: string[];
}

export interface SchemaError {
  index: number;
  message: string;
}

export interface SchemaExtract {
  blocks: SchemaBlock[];
  /** Every @type found anywhere in the graph, deduped. */
  schemaTypes: string[];
  hasJsonLd: boolean;
  hasMicrodata: boolean;
  hasRdfa: boolean;
  /** True when at least one block failed to parse or lacked required keys. */
  hasInvalidJsonLd: boolean;
  errors: SchemaError[];
  /** Flattened nodes, with @graph unwrapped, for entity checks. */
  nodes: Record<string, unknown>[];
  organization: OrganizationEntity | null;
  article: ArticleEntity | null;
  breadcrumbCount: number;
  faqQuestionCount: number;
  /** Same @type declared by more than one block — usually a plugin conflict. */
  conflictingTypes: string[];
}

export interface OrganizationEntity {
  name: string | null;
  url: string | null;
  logo: string | null;
  description: string | null;
  sameAs: string[];
}

export interface ArticleEntity {
  headline: string | null;
  author: string | null;
  datePublished: string | null;
  dateModified: string | null;
  image: string | null;
  missingProps: string[];
}

const ARTICLE_TYPES = new Set(['article', 'blogposting', 'newsarticle', 'techarticle', 'report', 'scholarlyarticle']);
const ORG_TYPES = new Set(['organization', 'localbusiness', 'corporation', 'onlinestore', 'store', 'ngo', 'educationalorganization']);

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function typeNames(node: Record<string, unknown>): string[] {
  return asArray(node['@type'])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.replace(/^https?:\/\/schema\.org\//i, ''));
}

/** Depth-first flatten, unwrapping @graph and nested entity references. */
function flattenNodes(value: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (depth > 12 || value === null || typeof value !== 'object') return;

  if (Array.isArray(value)) {
    for (const item of value) flattenNodes(item, out, depth + 1);
    return;
  }

  const node = value as Record<string, unknown>;
  if (Array.isArray(node['@graph'])) {
    for (const item of node['@graph']) flattenNodes(item, out, depth + 1);
  }
  if (node['@type'] !== undefined) out.push(node);

  for (const [key, child] of Object.entries(node)) {
    if (key === '@graph' || key === '@context') continue;
    if (child !== null && typeof child === 'object') flattenNodes(child, out, depth + 1);
  }
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') return normalizeText(value) || null;
  if (Array.isArray(value)) return textOf(value[0]);
  if (value !== null && typeof value === 'object') {
    const node = value as Record<string, unknown>;
    return textOf(node['name'] ?? node['@id'] ?? node['url']);
  }
  return null;
}

export function extractSchema(doc: PageDocument): SchemaExtract {
  const { $ } = doc;
  const blocks: SchemaBlock[] = [];
  const errors: SchemaError[] = [];

  $('script[type="application/ld+json"]').each((index, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) {
      const message = 'Empty JSON-LD block';
      errors.push({ index, message });
      blocks.push({ index, raw, parsed: null, types: [], valid: false, errors: [message] });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const message = `Invalid JSON: ${(err as Error).message}`;
      errors.push({ index, message });
      blocks.push({ index, raw, parsed: null, types: [], valid: false, errors: [message] });
      return;
    }

    const blockErrors: string[] = [];
    const localNodes: Record<string, unknown>[] = [];
    flattenNodes(parsed, localNodes);

    // A block with no @type declares nothing; a block with no @context is not
    // interpretable as schema.org. Both are silently discarded by search
    // engines, which is exactly why they need surfacing.
    if (localNodes.length === 0) blockErrors.push('No @type declared');
    const root = Array.isArray(parsed) ? parsed[0] : parsed;
    const hasContext =
      root !== null && typeof root === 'object' && (root as Record<string, unknown>)['@context'] !== undefined;
    if (!hasContext) blockErrors.push('Missing @context');

    for (const message of blockErrors) errors.push({ index, message });

    blocks.push({
      index,
      raw,
      parsed,
      types: [...new Set(localNodes.flatMap(typeNames))],
      valid: blockErrors.length === 0,
      errors: blockErrors,
    });
  });

  const nodes: Record<string, unknown>[] = [];
  for (const block of blocks) {
    if (block.parsed !== null) flattenNodes(block.parsed, nodes);
  }

  const schemaTypes = [...new Set(nodes.flatMap(typeNames))];

  const orgNode = nodes.find((n) => typeNames(n).some((t) => ORG_TYPES.has(t.toLowerCase())));
  const articleNode = nodes.find((n) => typeNames(n).some((t) => ARTICLE_TYPES.has(t.toLowerCase())));

  const organization: OrganizationEntity | null = orgNode
    ? {
        name: textOf(orgNode['name']),
        url: textOf(orgNode['url']),
        logo: textOf(orgNode['logo']),
        description: textOf(orgNode['description']),
        sameAs: asArray(orgNode['sameAs']).filter((s): s is string => typeof s === 'string'),
      }
    : null;

  let article: ArticleEntity | null = null;
  if (articleNode) {
    const required = ['headline', 'author', 'datePublished', 'dateModified', 'image'] as const;
    article = {
      headline: textOf(articleNode['headline']),
      author: textOf(articleNode['author']),
      datePublished: textOf(articleNode['datePublished']),
      dateModified: textOf(articleNode['dateModified']),
      image: textOf(articleNode['image']),
      missingProps: required.filter((prop) => articleNode[prop] === undefined),
    };
  }

  const breadcrumbNode = nodes.find((n) => typeNames(n).some((t) => t.toLowerCase() === 'breadcrumblist'));
  const faqNode = nodes.find((n) => typeNames(n).some((t) => t.toLowerCase() === 'faqpage'));

  // Same @type from two different blocks: a theme and a plugin both emitting
  // markup is the usual cause, and the contradictory claims make engines
  // distrust all of it rather than pick a side.
  const perBlockTypes = blocks.map((b) => new Set(b.types.map((t) => t.toLowerCase())));
  const conflictingTypes = [...new Set(
    [...new Set(schemaTypes.map((t) => t.toLowerCase()))].filter(
      (type) => perBlockTypes.filter((set) => set.has(type)).length > 1,
    ),
  )];

  return {
    blocks,
    schemaTypes,
    hasJsonLd: blocks.length > 0,
    hasMicrodata: $('[itemscope]').length > 0,
    hasRdfa: $('[typeof], [vocab]').length > 0,
    hasInvalidJsonLd: blocks.some((b) => !b.valid),
    errors,
    nodes,
    organization,
    article,
    breadcrumbCount: breadcrumbNode ? asArray(breadcrumbNode['itemListElement']).length : 0,
    faqQuestionCount: faqNode ? asArray(faqNode['mainEntity']).length : 0,
    conflictingTypes,
  };
}
