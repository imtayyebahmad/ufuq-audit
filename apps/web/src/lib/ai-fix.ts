/**
 * AI Fix Generator — turns one issue's catalog copy into a copy-pasteable fix.
 *
 * Real path (ANTHROPIC_API_KEY or OPENAI_API_KEY set): calls the provider,
 * same "optional dependency, dynamic import, graceful degrade" pattern as
 * lib/trigger-audit.ts's bullmq usage. Neither SDK is installed in apps/web,
 * so this path is type-safe (see types/ai-sdks.d.ts) but not yet runtime-
 * verified in this environment.
 *
 * Fallback path (the only one that actually runs here): a deterministic
 * template keyed off `aiPromptKey`'s prefix, using the issue's own catalog
 * copy — not a canned string unrelated to the issue.
 */

export interface FixContext {
  issueKey: string;
  aiPromptKey: string;
  title: string;
  description: string;
  howToFix: string;
  domain: string;
  sampleUrl?: string;
}

export interface FixResult {
  source: 'AI' | 'MOCK';
  model?: string;
  content: string;
  note?: string;
}

function buildPrompt(ctx: FixContext): string {
  return [
    `You are an SEO/AEO fix generator. Produce only the fix content requested — no preamble, no explanation.`,
    `Issue: ${ctx.title}`,
    `Description: ${ctx.description}`,
    `How to fix: ${ctx.howToFix}`,
    ctx.sampleUrl ? `Example affected URL: ${ctx.sampleUrl}` : null,
    `Domain: ${ctx.domain}`,
  ].filter(Boolean).join('\n');
}

export async function generateFix(ctx: FixContext): Promise<FixResult> {
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  if (anthropicKey) {
    try {
      const mod = await import(/* webpackIgnore: true */ '@anthropic-ai/sdk');
      const Anthropic = mod.default ?? mod;
      const client = new Anthropic({ apiKey: anthropicKey });
      const message = await client.messages.create({
        model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5',
        max_tokens: 600,
        messages: [{ role: 'user', content: buildPrompt(ctx) }],
      });
      const text = (message.content as Array<{ type: string; text?: string }>)
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
      if (text) return { source: 'AI', model: message.model, content: text };
    } catch (err) {
      console.error('[ai-fix] Anthropic call failed, falling back to template:', err instanceof Error ? err.message : err);
    }
  } else if (openaiKey) {
    try {
      const mod = await import(/* webpackIgnore: true */ 'openai');
      const OpenAI = mod.default ?? mod;
      const client = new OpenAI({ apiKey: openaiKey });
      const completion = await client.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [{ role: 'user', content: buildPrompt(ctx) }],
      });
      const text = completion.choices?.[0]?.message?.content ?? '';
      if (text) return { source: 'AI', model: completion.model, content: text };
    } catch (err) {
      console.error('[ai-fix] OpenAI call failed, falling back to template:', err instanceof Error ? err.message : err);
    }
  }

  return {
    source: 'MOCK',
    content: mockGenerate(ctx),
    note: anthropicKey || openaiKey
      ? 'The AI call failed — showing a template-based fix instead.'
      : 'No ANTHROPIC_API_KEY or OPENAI_API_KEY is configured — showing a template-based fix instead.',
  };
}

/** Deterministic, catalog-grounded fix templates — grouped by aiPromptKey prefix/exact match. */
function mockGenerate(ctx: FixContext): string {
  const key = ctx.aiPromptKey;
  const path = ctx.sampleUrl ? new URL(ctx.sampleUrl).pathname : '/example-page';
  const slug = path.replace(/^\/|\/$/g, '').split('/').pop() || 'home';
  const topic = slug.replace(/[-_]/g, ' ').trim() || ctx.domain;

  if (key.startsWith('title.')) {
    return `${cap(topic)} | ${brand(ctx.domain)} — ${shorten(ctx.description, 40)}`;
  }
  if (key.startsWith('meta-description.')) {
    return `${cap(topic)} at ${brand(ctx.domain)}: ${shorten(ctx.howToFix, 120)} Learn more and get started today.`;
  }
  if (key === 'h1.generate') {
    return `${cap(topic)}: ${shorten(ctx.description, 60)}`;
  }
  if (key.startsWith('image-alt.')) {
    return `${cap(topic)} — descriptive alt text illustrating ${topic} for screen readers and search engines.`;
  }
  if (key.startsWith('opengraph.')) {
    return [
      `<meta property="og:title" content="${cap(topic)} | ${brand(ctx.domain)}" />`,
      `<meta property="og:description" content="${shorten(ctx.howToFix, 120)}" />`,
      `<meta property="og:url" content="${ctx.sampleUrl ?? `https://${ctx.domain}${path}`}" />`,
      `<meta property="og:type" content="website" />`,
    ].join('\n');
  }
  if (key === 'aeo.direct-answer' || key === 'aeo.condense-answer') {
    return `${cap(topic)} is ${shorten(ctx.description, 50).toLowerCase()}. ${shorten(ctx.howToFix, 90)} This is stated directly so it can be quoted on its own.`;
  }
  if (key === 'aeo.question-headings') {
    return [`## What is ${topic}?`, `## How does ${topic} work?`, `## Why does ${topic} matter?`].join('\n');
  }
  if (key === 'aeo.faq-generate' || key === 'schema.faq') {
    return JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: `What is ${topic}?`,
          acceptedAnswer: { '@type': 'Answer', text: shorten(ctx.description, 100) },
        },
        {
          '@type': 'Question',
          name: `How do I get started with ${topic}?`,
          acceptedAnswer: { '@type': 'Answer', text: shorten(ctx.howToFix, 100) },
        },
      ],
    }, null, 2);
  }
  if (key === 'aeo.definition') {
    return `**${cap(topic)}** refers to ${shorten(ctx.description, 80).toLowerCase()}`;
  }
  if (key === 'aeo.summary') {
    return `**Key takeaways:**\n- ${shorten(ctx.description, 60)}\n- ${shorten(ctx.howToFix, 60)}`;
  }
  if (key === 'aeo.structure-content' || key === 'content.expand-outline') {
    return [`## Overview`, `## ${cap(topic)} details`, `## Common questions`, `## Summary`].join('\n');
  }
  if (key === 'content.simplify') {
    return `${cap(topic)}: ${shorten(ctx.description, 70)} ${shorten(ctx.howToFix, 70)}`;
  }
  if (key === 'schema.breadcrumb') {
    return JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `https://${ctx.domain}/` },
        { '@type': 'ListItem', position: 2, name: cap(topic), item: ctx.sampleUrl ?? `https://${ctx.domain}${path}` },
      ],
    }, null, 2);
  }
  if (key === 'schema.article') {
    return JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Article',
      headline: cap(topic), author: { '@type': 'Organization', name: brand(ctx.domain) },
      datePublished: new Date().toISOString().slice(0, 10),
    }, null, 2);
  }
  if (key === 'schema.product') {
    return JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Product',
      name: cap(topic), brand: { '@type': 'Brand', name: brand(ctx.domain) },
    }, null, 2);
  }
  if (key.startsWith('schema.')) {
    return JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebPage', name: cap(topic) }, null, 2);
  }
  if (key === 'geo.organization-schema') {
    return JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Organization',
      name: brand(ctx.domain), url: `https://${ctx.domain}/`, sameAs: [],
    }, null, 2);
  }
  if (key === 'geo.llms-txt') {
    return [`# ${brand(ctx.domain)}`, ``, `> ${shorten(ctx.description, 100)}`, ``, `## Docs`, `- [${cap(topic)}](https://${ctx.domain}${path})`].join('\n');
  }
  if (key === 'sec.csp-policy') {
    return `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'`;
  }
  if (key === 'sec.headers-config') {
    return [
      `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`,
      `X-Content-Type-Options: nosniff`,
      `X-Frame-Options: DENY`,
      `Referrer-Policy: strict-origin-when-cross-origin`,
    ].join('\n');
  }
  if (key === 'perf.resource-hints') {
    return `<link rel="preconnect" href="https://${ctx.domain}" />\n<link rel="dns-prefetch" href="https://${ctx.domain}" />`;
  }
  if (key === 'perf.cache-policy') {
    return `Cache-Control: public, max-age=31536000, immutable`;
  }
  if (key === 'robots.generate') {
    return `User-agent: *\nAllow: /\nSitemap: https://${ctx.domain}/sitemap.xml`;
  }
  if (key === 'canonical.suggest') {
    return `<link rel="canonical" href="${ctx.sampleUrl ?? `https://${ctx.domain}${path}`}" />`;
  }
  if (key === 'anchor-text.rewrite') {
    return `${cap(topic)} guide`;
  }

  // Generic fallback: no specific template for this key yet.
  return shorten(ctx.howToFix, 200);
}

function cap(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}
function brand(domain: string): string {
  return cap(domain.split('.')[0]);
}
function shorten(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1).trimEnd()}…`;
}
