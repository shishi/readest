// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest';
import { countSyncedRecords } from '@/hooks/useSync';
import type { BookDataRecord } from '@/types/book';

const rec = (over: Partial<BookDataRecord>): BookDataRecord => ({
  id: 'id',
  book_hash: 'hash',
  user_id: 'user',
  updated_at: 1,
  deleted_at: null,
  ...over,
});

describe('countSyncedRecords', () => {
  afterEach(() => localStorage.removeItem('user'));

  test('counts only uploaded, non-deleted books', () => {
    const records: BookDataRecord[] = [
      rec({ book_hash: 'a', uploaded_at: '2024-01-01' }), // uploaded → counted
      rec({ book_hash: 'b', uploaded_at: null }), // metadata-only → skipped
      rec({ book_hash: 'c', uploaded_at: undefined }), // metadata-only → skipped
      rec({ book_hash: 'd', uploaded_at: '2024-01-02', deleted_at: 123 }), // deleted → skipped
    ];
    expect(countSyncedRecords('books', records)).toBe(1);
  });

  test('counts NAS history whose source is valid for the signed-in account', () => {
    localStorage.setItem('user', JSON.stringify({ id: 'user' }));
    const nas = {
      ...rec({
        book_hash: 'nas_ee11cbb19052e40b07aac0ca060c23ee_15384d7dc2e4ef7a8a57545d1ca0f14f',
        uploaded_at: null,
      }),
      format: 'CBZ',
      metadata: JSON.stringify({ nasArchivePath: '/nas-books/book.cbz?dl' }),
    };
    const wrongSource = {
      ...nas,
      metadata: JSON.stringify({ nasArchivePath: 'https://another.example/book.cbz?dl' }),
    };

    expect(countSyncedRecords('books', [nas])).toBe(1);
    expect(
      countSyncedRecords('books', [
        wrongSource,
        { ...nas, user_id: 'other' },
        { ...nas, deleted_at: 2 },
      ]),
    ).toBe(0);

    const seenAt = '2026-11-28T12:00:00.000Z';
    const beforeRefresh = {
      lastSyncedAt: Date.parse(seenAt),
      hashIndex: new Map([[nas.book_hash, 0]]),
    };
    expect(countSyncedRecords('books', [{ ...nas, synced_at: seenAt }], beforeRefresh)).toBe(0);
    expect(
      countSyncedRecords(
        'books',
        [{ ...nas, synced_at: '2026-11-28T12:15:00.000Z' }],
        beforeRefresh,
      ),
    ).toBe(1);
  });

  test('does not require an upload state for non-book records', () => {
    // configs/notes have no upload concept; count every live (non-deleted) record.
    const records: BookDataRecord[] = [
      rec({ book_hash: 'a' }),
      rec({ book_hash: 'b', deleted_at: 5 }),
    ];
    expect(countSyncedRecords('configs', records)).toBe(1);
    expect(countSyncedRecords('notes', records)).toBe(1);
  });

  test('returns 0 for empty, null, or undefined records', () => {
    expect(countSyncedRecords('books', [])).toBe(0);
    expect(countSyncedRecords('books', null)).toBe(0);
    expect(countSyncedRecords('books', undefined)).toBe(0);
  });
});
