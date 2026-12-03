// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { Book, BooksGroup } from '@/types/book';

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: { new: vi.fn(async () => ({ popup: vi.fn(), close: vi.fn() })) },
  MenuItem: { new: vi.fn(async (options: { text: string }) => ({ ...options, close: vi.fn() })) },
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  revealItemInDir: vi.fn(),
}));

const appService = vi.hoisted(() => ({
  hasContextMenu: false,
  isLinuxApp: false,
  isAndroidApp: true,
  isMobileApp: true,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { localBooksDir: '/books' } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string) => text,
}));

vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook: vi.fn() }),
}));

vi.mock('@/app/library/components/BookItem', () => ({
  default: () => null,
}));

vi.mock('@/app/library/components/GroupItem', () => ({
  default: () => null,
}));

const BookshelfItem = (await import('@/app/library/components/BookshelfItem')).default;

const book: Book = {
  hash: 'hash-1',
  format: 'EPUB',
  title: 'Test Book',
  author: 'Test Author',
  createdAt: 0,
  updatedAt: 0,
  downloadedAt: 1,
};

const group: BooksGroup = {
  id: 'fiction',
  name: 'Fiction',
  displayName: 'Fiction',
  books: [book],
  updatedAt: 0,
};

/**
 * Mirrors the library page: select mode and the selected set live above the
 * item, so every toggle re-renders it with new props.
 */
const Harness = ({
  onToggle,
  item = book,
}: {
  onToggle: (id: string) => void;
  item?: Book | BooksGroup;
}) => {
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selected, setSelected] = useState(false);
  return (
    <BookshelfItem
      mode='grid'
      item={item}
      coverFit='crop'
      isSelectMode={isSelectMode}
      itemSelected={selected}
      transferProgress={null}
      setLoading={vi.fn()}
      toggleSelection={(id: string) => {
        setSelected((prev) => !prev);
        onToggle(id);
      }}
      handleGroupBooks={vi.fn()}
      handleBookDownload={vi.fn(async () => true)}
      handleBookUpload={vi.fn(async () => true)}
      handleBookDelete={vi.fn(async () => true)}
      handleSetSelectMode={setIsSelectMode}
      handleShowDetailsBook={vi.fn()}
      handleLibraryNavigation={vi.fn()}
      handleUpdateReadingStatus={vi.fn()}
      showTimeRemaining={false}
    />
  );
};

const getItem = () => screen.getByRole('button', { name: 'Test Book' });
const touch = { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 50 };

describe('bookshelf long-press selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    appService.isAndroidApp = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it.each([
    'before',
    'after',
  ])('selects once when the Android WebView sends a context menu %s release', (order) => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');

    if (order === 'after') fireEvent.pointerUp(item, touch);
    fireEvent.contextMenu(item, touch);
    if (order === 'before') fireEvent.pointerUp(item, touch);
    act(() => void vi.advanceTimersByTime(500));

    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('selects a web book held for 444 ms', () => {
    appService.isAndroidApp = false;
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(444));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');
  });

  it('selects a web group when the finger drifts 12 px', () => {
    appService.isAndroidApp = false;
    const onToggle = vi.fn();
    render(<Harness item={group} onToggle={onToggle} />);
    const item = screen.getByRole('button', { name: 'Fiction' });

    fireEvent.pointerDown(item, touch);
    fireEvent.pointerMove(item, { ...touch, clientX: 62 });
    act(() => void vi.advanceTimersByTime(630));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('fiction');
  });

  it('continues a web long press when the browser sends an early context menu', () => {
    appService.isAndroidApp = false;
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.contextMenu(item, touch);
    act(() => void vi.advanceTimersByTime(330));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('hash-1');
  });

  it('selects once when the WebView fires contextmenu before the long-press timer', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, touch);
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.contextMenu(item, touch);
    act(() => void vi.advanceTimersByTime(500));

    expect(onToggle).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(item, touch);
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('still toggles on a plain tap once select mode is on', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const item = getItem();

    fireEvent.pointerDown(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    fireEvent.pointerUp(item, { pointerId: 1, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(item, { pointerId: 2, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(item, { pointerId: 2, clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(500));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it.each(['added', 'removed'])('selects current group members after a book is %s', (change) => {
    const secondBook = { ...book, hash: 'hash-2' };
    const onSelection = vi.fn();
    const groupCard = (books: Book[]) => {
      const group: BooksGroup = {
        id: 'fiction',
        name: 'Fiction',
        displayName: 'Fiction',
        books,
        updatedAt: 0,
      };
      return (
        <BookshelfItem
          mode='grid'
          item={group}
          coverFit='crop'
          isSelectMode
          itemSelected={false}
          transferProgress={null}
          setLoading={vi.fn()}
          toggleSelection={() => onSelection(group.books.map((member) => member.hash))}
          handleGroupBooks={vi.fn()}
          handleBookDownload={vi.fn(async () => true)}
          handleBookUpload={vi.fn(async () => true)}
          handleBookDelete={vi.fn(async () => true)}
          handleSetSelectMode={vi.fn()}
          handleShowDetailsBook={vi.fn()}
          handleLibraryNavigation={vi.fn()}
          handleUpdateReadingStatus={vi.fn()}
          showTimeRemaining={false}
        />
      );
    };
    const initial = change === 'added' ? [book] : [book, secondBook];
    const current = change === 'added' ? [book, secondBook] : [book];
    const { rerender } = render(groupCard(initial));
    const card = screen.getByRole('button', { name: 'Fiction' });
    rerender(groupCard(current));
    expect(screen.getByRole('button', { name: 'Fiction' })).toBe(card);

    fireEvent.click(card);

    expect(onSelection).toHaveBeenCalledExactlyOnceWith(current.map((member) => member.hash));
  });
});
