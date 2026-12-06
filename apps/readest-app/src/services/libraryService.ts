import { AppService, FileSystem, SaveLibraryBooksOptions } from '@/types/system';
import { Book } from '@/types/book';
import {
  getConfigFilename,
  getCoverFilename,
  getLibraryFilename,
  getLocalBookFilename,
} from '@/utils/book';
import {
  canViewNasArchiveBook,
  getNasArchiveBookHash,
  isNasHistoryHash,
  isNasArchiveBook,
  getNasArchiveReference,
  NAS_LEGACY_HISTORY_OWNER,
  NAS_LEGACY_HISTORY_SIGN_IN,
  readNasArchiveAccount,
} from '@/utils/nasBooks';
import { safeLoadJSON, safeSaveJSON } from './persistence';

const COVER_CONCURRENCY = 20;

/** A shared browser can retain another account's NAS rows on disk. */
export async function getPrivateNasArchiveHashes(
  appService: Pick<AppService, 'readFile'>,
  account = readNasArchiveAccount(),
): Promise<Set<string>> {
  for (const filename of [getLibraryFilename(), `${getLibraryFilename()}.bak`]) {
    try {
      const data = await appService.readFile(filename, 'Books', 'text');
      if (typeof data !== 'string') continue;
      const books: Book[] = JSON.parse(data);
      if (!Array.isArray(books)) continue;
      return new Set(
        books.filter((book) => !canViewNasArchiveBook(book, account)).map(({ hash }) => hash),
      );
    } catch {
      // Fall back to the backup used by the regular library loader.
    }
  }
  return new Set();
}

async function processInBatches<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += concurrency) {
    await Promise.all(items.slice(i, i + concurrency).map(fn));
  }
}

export async function loadLibraryBooks(
  fs: FileSystem,
  generateCoverImageUrl: (book: Book) => Promise<string>,
): Promise<Book[]> {
  const libraryFilename = getLibraryFilename();

  if (!(await fs.exists('', 'Books'))) {
    await fs.createDir('', 'Books', true);
  }

  const books = await safeLoadJSON<Book[]>(fs, libraryFilename, 'Books', []);
  const account = readNasArchiveAccount();
  const signIn = Date.parse(
    typeof window === 'undefined' ? '' : (localStorage.getItem(NAS_LEGACY_HISTORY_SIGN_IN) ?? ''),
  );
  const legacy = books.filter(
    (book) =>
      book.nasArchiveOwnerId === undefined &&
      book.createdAt >= signIn &&
      book.updatedAt >= signIn &&
      book.url &&
      getNasArchiveReference(book.url),
  );
  if (account && legacy.length && localStorage.getItem(NAS_LEGACY_HISTORY_OWNER) === account) {
    const existing = new Set(books.map(({ hash }) => hash));
    const migrated: Book[] = [];
    for (const book of legacy) {
      const reference = getNasArchiveReference(book.url!)!;
      const hash = getNasArchiveBookHash(reference, account);
      if (!existing.has(hash) && !book.deletedAt) {
        const next = { ...book, hash, nasArchiveOwnerId: account };
        await fs.createDir(hash, 'Books', true);
        for (const filename of [getConfigFilename, getCoverFilename]) {
          const oldPath = filename(book);
          const newPath = filename(next);
          if ((await fs.exists(oldPath, 'Books')) && !(await fs.exists(newPath, 'Books'))) {
            await fs.copyFile(oldPath, 'Books', newPath, 'Books');
          }
        }
        existing.add(hash);
        migrated.push(next);
      }
      migrated.push({
        ...book,
        nasArchiveOwnerId: account,
        deletedAt: book.deletedAt ?? Date.now(),
      });
    }
    await saveLibraryBooks(fs, migrated);
    const replacements = new Map(migrated.map((book) => [book.hash, book]));
    books.splice(
      0,
      books.length,
      ...books.filter((book) => !replacements.has(book.hash)),
      ...migrated,
    );
  }
  const visible = books.filter((book) => canViewNasArchiveBook(book, account));

  await processInBatches(visible, COVER_CONCURRENCY, async (book) => {
    book.coverImageUrl = await generateCoverImageUrl(book);
    if (isNasArchiveBook(book)) {
      const saved = await fs.exists(getLocalBookFilename(book), 'Books');
      book.downloadedAt = saved ? (book.downloadedAt ?? Date.now()) : null;
    }
    book.updatedAt ??= book.lastUpdated || Date.now();
  });

  return visible;
}

export async function saveLibraryBooks(
  fs: FileSystem,
  books: Book[],
  options?: SaveLibraryBooksOptions,
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const incoming = books.map(({ coverImageUrl, ...rest }) => rest);

  if (options?.replace) {
    const account = readNasArchiveAccount();
    const existing = await safeLoadJSON<Book[]>(fs, getLibraryFilename(), 'Books', []);
    const hidden = existing.filter((book) => !canViewNasArchiveBook(book, account));
    const legacyNasTombstones = existing.filter(
      (book) =>
        book.deletedAt &&
        book.nasArchiveOwnerId === account &&
        book.url &&
        getNasArchiveReference(book.url) &&
        !isNasHistoryHash(book.hash),
    );
    const retained = new Map(
      [...hidden, ...legacyNasTombstones, ...incoming].map((book) => [book.hash, book]),
    );
    await safeSaveJSON(fs, getLibraryFilename(), 'Books', [...retained.values()]);
    return;
  }

  // Merge-floor: treat the on-disk library as a floor. A routine save may add
  // new books or modify existing rows (including setting `deletedAt`
  // tombstones), but it must never silently drop a book that exists on disk.
  // This stops a stale or partially-loaded in-memory library (e.g. the
  // cold-start "Open with" race) from wiping library.json. Deliberate removals
  // must go through `{ replace: true }`.
  const existing = await safeLoadJSON<Book[]>(fs, getLibraryFilename(), 'Books', []);
  const merged = new Map<string, Book>();
  for (const book of existing) merged.set(book.hash, book);
  for (const book of incoming) merged.set(book.hash, book); // incoming wins per hash
  await safeSaveJSON(fs, getLibraryFilename(), 'Books', Array.from(merged.values()));
}
