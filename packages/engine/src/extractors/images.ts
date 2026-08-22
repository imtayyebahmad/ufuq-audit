import { normalizeText, resolveUrl, type PageDocument } from './parse.ts';

/** Image extraction for alt-text coverage and CLS-related dimension checks. */

export interface ImageInfo {
  src: string | null;
  alt: string | null;
  /** alt="" — a valid declaration that the image is decorative. */
  isDecorative: boolean;
  hasWidth: boolean;
  hasHeight: boolean;
  hasSrcset: boolean;
  loading: string | null;
  format: string | null;
}

export interface ImagesExtract {
  images: ImageInfo[];
  imagesTotal: number;
  /** Missing the attribute entirely — alt="" is a declaration, not an omission. */
  imagesMissingAlt: number;
  imagesDecorative: number;
  imagesMissingDimensions: number;
  imagesWithoutSrcset: number;
  imagesLegacyFormat: number;
  altCoverage: number;
}

const MODERN_FORMATS = new Set(['webp', 'avif', 'svg']);

function formatOf(src: string | null): string | null {
  if (!src) return null;
  const match = src.split('?')[0]?.match(/\.([a-z0-9]{2,5})$/i);
  return match ? (match[1] ?? '').toLowerCase() : null;
}

export function extractImages(doc: PageDocument): ImagesExtract {
  const images: ImageInfo[] = [];

  doc.$('img').each((_, el) => {
    const $el = doc.$(el);
    const altAttr = $el.attr('alt');
    const src = resolveUrl(doc, $el.attr('src') ?? $el.attr('data-src') ?? null);
    // A CSS aspect-ratio also reserves space, so an inline style counts.
    const style = $el.attr('style') ?? '';
    const hasAspectRatio = /aspect-ratio\s*:/i.test(style);

    images.push({
      src,
      alt: altAttr === undefined ? null : normalizeText(altAttr),
      isDecorative: altAttr !== undefined && normalizeText(altAttr) === '',
      hasWidth: $el.attr('width') !== undefined || hasAspectRatio,
      hasHeight: $el.attr('height') !== undefined || hasAspectRatio,
      hasSrcset: $el.attr('srcset') !== undefined,
      loading: $el.attr('loading') ?? null,
      format: formatOf(src),
    });
  });

  const contentImages = images.filter((img) => !img.isDecorative);
  const missingAlt = images.filter((img) => img.alt === null).length;

  return {
    images,
    imagesTotal: images.length,
    imagesMissingAlt: missingAlt,
    imagesDecorative: images.filter((img) => img.isDecorative).length,
    imagesMissingDimensions: images.filter((img) => !img.hasWidth || !img.hasHeight).length,
    imagesWithoutSrcset: images.filter((img) => !img.hasSrcset).length,
    imagesLegacyFormat: images.filter((img) => img.format !== null && !MODERN_FORMATS.has(img.format)).length,
    altCoverage: contentImages.length === 0 ? 1 : (contentImages.length - missingAlt) / contentImages.length,
  };
}
