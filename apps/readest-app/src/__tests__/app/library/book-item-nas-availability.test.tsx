import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';
import RecentShelf from '@/app/library/components/RecentShelf';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string, values?: Record<string, unknown>) =>
    text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? '')),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

const book: Book = {
  hash: 'nas-comic',
  title: 'NAS Comic',
  author: '',
  format: 'CBZ',
  url: `${window.location.origin}/nas-books/comic.cbz?dl`,
  createdAt: 1,
  updatedAt: 1,
};
const props = {
  mode: 'grid' as const,
  coverFit: 'crop' as const,
  isSelectMode: false,
  bookSelected: false,
  transferProgress: null,
  handleBookUpload: vi.fn(),
  handleBookDownload: vi.fn(),
  showBookDetailsModal: vi.fn(),
  showTimeRemaining: false,
};

afterEach(cleanup);

it('shows a NAS cover overlay until the download finishes', () => {
  const { rerender } = render(<BookItem {...props} book={book} />);
  expect(screen.getByRole('img', { name: 'Streaming' })).toBeTruthy();

  rerender(<BookItem {...props} book={book} transferProgress={48} />);
  expect(screen.queryByRole('img', { name: 'Streaming' })).toBeNull();
  expect(
    screen
      .getByRole('progressbar', { name: 'Downloading NAS Comic' })
      .getAttribute('aria-valuenow'),
  ).toBe('48');

  rerender(<BookItem {...props} book={{ ...book, downloadedAt: 2 }} />);
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('img', { name: 'Available Offline' })).toBeNull();
  expect(screen.queryByRole('img', { name: 'Streaming' })).toBeNull();
});

it('keeps the book title as its button name and describes availability when focused', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    render(
      <RecentShelf
        books={[book]}
        coverFit='crop'
        autoColumns
        fixedColumns={6}
        isSelectMode={false}
        selectedBooks={new Set()}
        onOpenBook={vi.fn()}
        toggleSelection={vi.fn()}
        handleSetSelectMode={vi.fn()}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        showBookDetailsModal={vi.fn()}
        showTimeRemaining={false}
        transferProgress={{}}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'NAS Comic', description: 'Streaming' }),
    ).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});
