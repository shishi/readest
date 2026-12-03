import { Blob, File } from 'node:buffer';
import { afterEach, expect, test, vi } from 'vitest';

import { downloadNasArchive } from '@/services/opds/nasArchiveDownload';

const archiveUrl = 'https://example.test/catalog/Volume%201.zip';
const timestamp = 'Tue, 25 Nov 2025 01:00:00 GMT';

const interruptedResponse = (validator: Record<string, string>) => {
  let firstChunk = true;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (firstChunk) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        firstChunk = false;
      } else {
        controller.error(new TypeError('Connection closed'));
      }
    },
  });
  return new Response(body, { headers: { 'Content-Length': '8', ...validator } });
};

const partialResponse = (contentRange: string, etag: string, body = new Uint8Array([5, 6, 7, 8])) =>
  new Response(body, {
    status: 206,
    headers: { 'Content-Range': contentRange, ETag: etag },
  });

const stubStorage = (writableAvailable = true) => {
  const contents: number[] = [];
  let position = 0;
  const writable = {
    write: vi.fn(async (data: Uint8Array) => {
      contents.splice(position, data.length, ...data);
      position += data.length;
    }),
    truncate: async (size: number) => {
      contents.length = size;
    },
    seek: async (offset: number) => {
      position = offset;
    },
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  const removeEntry = vi.fn(async (_name: string) => {});
  const getFileHandle = vi.fn(async (name: string, _options: { create: boolean }) => ({
    createWritable: writableAvailable ? async () => writable : undefined,
    getFile: async () => new File([Uint8Array.from(contents)], name),
  }));
  vi.stubGlobal('Blob', Blob);
  vi.stubGlobal('File', File);
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getFileHandle, removeEntry }) },
  });
  return { getFileHandle, removeEntry, writable };
};

afterEach(() => vi.unstubAllGlobals());

test('resumes an interrupted archive from the last written byte', async () => {
  const { getFileHandle, removeEntry, writable } = stubStorage();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse({ ETag: '"v1"' }))
    .mockResolvedValueOnce(partialResponse('bytes 4-7/8', '"v1"'));
  vi.stubGlobal('fetch', fetch);
  const progress = vi.fn();

  const result = await downloadNasArchive(archiveUrl, progress, {
    Authorization: 'test-authorization',
  });
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
    'test-authorization',
  );
  expect(Object.fromEntries(new Headers(fetch.mock.calls[1]?.[1]?.headers))).toEqual({
    authorization: 'test-authorization',
    'if-range': '"v1"',
    range: 'bytes=4-',
  });
  expect([...new Uint8Array(await result.file.arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(result.file.name).toBe('Volume 1.zip');
  expect(progress.mock.calls.map(([payload]) => [payload.progress, payload.total])).toEqual([
    [4, 8],
    [8, 8],
  ]);
  expect(writable.close).toHaveBeenCalledOnce();
  expect(removeEntry).not.toHaveBeenCalled();
  await result.release();
  expect(removeEntry).toHaveBeenCalledWith(getFileHandle.mock.calls[0]?.[0]);
});

test('uses a matching Last-Modified date when no ETag is available', async () => {
  stubStorage();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      interruptedResponse({
        'Last-Modified': timestamp,
        Date: 'Wed, 26 Nov 2025 01:00:00 GMT',
      }),
    )
    .mockResolvedValueOnce(
      new Response(new Uint8Array([5, 6, 7, 8]), {
        status: 206,
        headers: { 'Content-Range': 'bytes 4-7/8', 'Last-Modified': timestamp },
      }),
    );
  vi.stubGlobal('fetch', fetch);

  const { file, release } = await downloadNasArchive(archiveUrl);
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('If-Range')).toBe(timestamp);
  expect(file.size).toBe(8);
  await release();
});

test('replaces the entire partial file if the second response is a full archive', async () => {
  stubStorage();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse({ ETag: '"v1"' }))
    .mockResolvedValueOnce(
      new Response(new Uint8Array([9, 8, 7]), {
        headers: { 'Content-Length': '3', ETag: '"v2"' },
      }),
    );
  vi.stubGlobal('fetch', fetch);

  const { file, release } = await downloadNasArchive(archiveUrl);
  expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([9, 8, 7]);
  expect(fetch).toHaveBeenCalledTimes(2);
  await release();
});

test.each([
  ['first byte', 'bytes 3-7/8', '"v1"'],
  ['last byte', 'bytes 4-6/8', '"v1"'],
  ['total size', 'bytes 4-7/9', '"v1"'],
  ['validator', 'bytes 4-7/8', '"v2"'],
])('discards a partial response with a mismatched %s', async (_label, contentRange, etag) => {
  const { removeEntry, writable } = stubStorage();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse({ ETag: '"v1"' }))
    .mockResolvedValueOnce(partialResponse(contentRange, etag));
  vi.stubGlobal('fetch', fetch);

  await expect(downloadNasArchive(archiveUrl)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(writable.write).toHaveBeenCalledOnce();
  expect(writable.close).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('rejects a clean EOF before the reported size if safe resumption is unavailable', async () => {
  const { removeEntry, writable } = stubStorage();
  const fetch = vi.fn(
    async () => new Response(new Uint8Array([1, 2]), { headers: { 'Content-Length': '4' } }),
  );
  vi.stubGlobal('fetch', fetch);

  await expect(downloadNasArchive(archiveUrl)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
  expect(writable.close).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('gives up after a second incomplete response and removes the partial file', async () => {
  const { removeEntry, writable } = stubStorage();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(interruptedResponse({ ETag: '"v1"' }))
    .mockResolvedValueOnce(partialResponse('bytes 4-7/8', '"v1"', new Uint8Array([5, 6])));
  vi.stubGlobal('fetch', fetch);

  await expect(downloadNasArchive(archiveUrl)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(writable.close).not.toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('reports an OPFS quota error without fetching a second time', async () => {
  const { removeEntry, writable } = stubStorage();
  const quotaError = new DOMException('Storage quota exceeded', 'QuotaExceededError');
  writable.write.mockRejectedValueOnce(quotaError);
  const fetch = vi.fn(async () => interruptedResponse({ ETag: '"v1"' }));
  vi.stubGlobal('fetch', fetch);

  await expect(downloadNasArchive(archiveUrl)).rejects.toBe(quotaError);
  expect(fetch).toHaveBeenCalledOnce();
  expect(writable.abort).toHaveBeenCalledOnce();
  expect(removeEntry).toHaveBeenCalledOnce();
});

test('uses the Blob download when the writable file API is unavailable', async () => {
  const { removeEntry } = stubStorage(false);
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => new Response(new Uint8Array([1, 2]), { headers: { 'Content-Length': '2' } }),
  );
  vi.stubGlobal('fetch', fetch);

  const { file, release } = await downloadNasArchive(archiveUrl, undefined, {
    Authorization: 'test-authorization',
  });
  expect(file.name).toBe('Volume 1.zip');
  expect(file.size).toBe(2);
  await release();
  expect(fetch).toHaveBeenCalledOnce();
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
    'test-authorization',
  );
  expect(removeEntry).toHaveBeenCalledOnce();
});
