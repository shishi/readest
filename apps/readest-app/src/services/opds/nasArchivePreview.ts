import { md5 } from '@/utils/md5';
import type { Book } from '@/types/book';
import { getURLFilename } from '@/utils/path';
import {
  canViewNasArchiveBook,
  getNasArchiveBookHash,
  getNasArchiveCoverUrl,
  getNasArchiveReference,
  NAS_LEGACY_HISTORY_OWNER,
  readNasArchiveAccount,
} from '@/utils/nasBooks';

const previews = new Map<string, Book>();

export const openNasArchivePreview = (url: string, title?: string, author?: string) => {
  const ownerId = readNasArchiveAccount();
  const reference = getNasArchiveReference(url);
  if (!reference) throw new Error('Invalid NAS archive URL');
  const book: Book = {
    hash:
      ownerId || localStorage.getItem(NAS_LEGACY_HISTORY_OWNER)
        ? getNasArchiveBookHash(reference, ownerId)
        : md5(`readest-nas-preview:${url}`),
    nasArchiveOwnerId: ownerId,
    format: 'CBZ',
    title: title || getURLFilename(url),
    author: author || '',
    url,
    coverImageUrl: getNasArchiveCoverUrl(url),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  previews.set(book.hash, book);
  return book;
};

export const getNasArchivePreview = (hash: string) => {
  const book = previews.get(hash);
  return book && canViewNasArchiveBook(book, readNasArchiveAccount()) ? book : undefined;
};

export const closeNasArchivePreview = (hash: string) => previews.delete(hash);
