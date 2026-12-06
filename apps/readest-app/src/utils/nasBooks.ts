import type { Book } from '@/types/book';
import { md5 } from '@/utils/md5';

export const isNasBooksURL = (url: URL, origin: string) =>
  url.origin === origin && url.pathname.startsWith('/nas-books/');

export const isNasArchiveTransfer = (url: URL, origin: string) =>
  isNasBooksURL(url, origin) &&
  /\.(zip|cbz)$/i.test(url.pathname) &&
  url.searchParams.has('dl') &&
  !url.searchParams.has('th');

export const isSameOriginNasArchiveURL = (url: string): boolean => {
  if (typeof window === 'undefined') return false;

  try {
    return isNasArchiveTransfer(new URL(url), window.location.origin);
  } catch {
    return false;
  }
};

export const isNasArchiveBook = (book?: Book | null): boolean =>
  !!book?.url && isSameOriginNasArchiveURL(book.url);

export const getNasArchiveReference = (url: string): string | undefined => {
  if (!isSameOriginNasArchiveURL(url)) return;
  return `${new URL(url).pathname}?dl`;
};

export const isNasArchiveReference = (reference: unknown): reference is string => {
  if (typeof reference !== 'string' || !reference.startsWith('/nas-books/')) return false;
  const origin = 'https://readest.invalid';
  const url = new URL(reference, origin);
  return isNasArchiveTransfer(url, origin) && `${url.pathname}?dl` === reference;
};

export const resolveNasArchiveReference = (reference?: string): string | undefined =>
  typeof window !== 'undefined' && isNasArchiveReference(reference)
    ? new URL(reference, window.location.origin).href
    : undefined;

const NAS_HISTORY_HASH = /^nas_([a-f0-9]{32})_[a-f0-9]{32}$/;

export const getNasArchiveBookHash = (reference: string, ownerId: string) =>
  `nas_${md5(ownerId)}_${md5(reference)}`;

export const isNasHistoryHash = (hash: string) => NAS_HISTORY_HASH.test(hash);

export const canAccessNasHistoryHash = (hash: string, ownerId: string): boolean => {
  const scope = NAS_HISTORY_HASH.exec(hash)?.[1];
  return scope === undefined || scope === md5(ownerId);
};

export const readNasArchiveAccount = () => {
  if (typeof window === 'undefined') return '';
  try {
    const id = JSON.parse(localStorage.getItem('user') ?? 'null')?.id;
    return typeof id === 'string' ? id : '';
  } catch {
    return '';
  }
};

export const NAS_LEGACY_HISTORY_OWNER = 'readest-nas-legacy-history-owner';
export const NAS_LEGACY_HISTORY_SIGN_IN = 'readest-nas-legacy-history-sign-in';

export const canViewNasArchiveBook = (book: Book, account: string): boolean => {
  if (!isNasArchiveBook(book)) return true;
  if (book.nasArchiveOwnerId !== undefined) return book.nasArchiveOwnerId === account;
  return !account && !localStorage.getItem(NAS_LEGACY_HISTORY_OWNER);
};

export const canSyncNasArchiveBook = (book: Book, account: string): boolean => {
  const reference = book.url && getNasArchiveReference(book.url);
  return (
    !!reference &&
    !!account &&
    book.nasArchiveOwnerId === account &&
    book.hash === getNasArchiveBookHash(reference, account)
  );
};

export const getNasArchiveCoverUrl = (url?: string): string | undefined => {
  if (!url || !isSameOriginNasArchiveURL(url)) return;
  const cover = new URL(url);
  // Copyparty advertises the full-size OPDS cover at the acquisition URL plus th=jf3.
  cover.search += '&th=jf3';
  cover.hash = '';
  return cover.href;
};

export function createNasArchiveFetcher(): typeof fetch {
  let version: string | null = null;
  let size: number | null = null;

  return async (input, init) => {
    const headers = new Headers(init?.headers);
    const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get('Range') ?? '');
    if (range && version) headers.set('If-Range', version);
    const response = await fetch(input, { ...init, headers, cache: 'no-store', redirect: 'error' });
    const lastModified = response.headers.get('Last-Modified');
    const length = Number(response.headers.get('Content-Length') ?? NaN);

    if (range) {
      const received = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
        response.headers.get('Content-Range') ?? '',
      );
      const [, start, end, total] = received?.map(Number) ?? [];
      if (
        response.status !== 206 ||
        start !== Number(range[1]) ||
        total === undefined ||
        !Number.isSafeInteger(total) ||
        total <= 0 ||
        end !== Math.min(Number(range[2]), total - 1) ||
        length !== end - start + 1 ||
        (size !== null && size !== total) ||
        (version !== null && version !== lastModified)
      ) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('The NAS did not return the requested range of this archive');
      }
      size = total;
    } else {
      if (!response.ok || !Number.isSafeInteger(length) || length <= 0) {
        throw new Error('The NAS did not return the size of this archive');
      }
      size = length;
    }

    version = lastModified;
    return response;
  };
}
