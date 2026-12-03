import type { Book } from '@/types/book';
import { isAudiobook, parseAbsFilePath } from '@/utils/audiobook';
import { canSyncNasArchiveBook, isNasArchiveBook, isNasHistoryHash } from '@/utils/nasBooks';
import { isFeedBook } from '@/services/rss/feedBookUrl';

export const canAdoptCloudBook = (book: Book, account: string): boolean => {
  if (book.deletedAt) return false;
  if (isNasArchiveBook(book) || isNasHistoryHash(book.hash)) {
    return canSyncNasArchiveBook(book, account);
  }
  if (isAudiobook(book)) return !!parseAbsFilePath(book.filePath);
  return !!book.uploadedAt || isFeedBook(book);
};
