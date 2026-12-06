import { getURLFilename } from '@/utils/path';
import { UploadFileError, webDownload, type ProgressHandler } from '@/utils/transfer';

const isIdentityEncoded = (headers: Headers) =>
  (headers.get('Content-Encoding') ?? 'identity').toLowerCase() === 'identity';

const getBodyLength = (headers: Headers) => {
  if (!isIdentityEncoded(headers)) return undefined;
  const rawLength = headers.get('Content-Length') ?? headers.get('X-Content-Length');
  if (rawLength === null) return undefined;
  const length = Number(rawLength);
  if (!/^\d+$/.test(rawLength) || !Number.isSafeInteger(length)) {
    throw new Error('Invalid archive download size');
  }
  return length;
};

const getRangeValidator = (headers: Headers) => {
  const etag = headers.get('ETag');
  if (etag !== null) {
    return /^"[^"\s]*"$/.test(etag) ? { header: 'ETag', value: etag } : undefined;
  }
  const modified = headers.get('Last-Modified');
  const date = headers.get('Date');
  if (modified && date && Date.parse(date) - Date.parse(modified) >= 1000) {
    return { header: 'Last-Modified', value: modified };
  }
  return undefined;
};

const archiveLock = 'readest-nas-downloads';
const temporaryName = /^readest-nas-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.zip$/i;

const leaseArchiveStorage = async (root: FileSystemDirectoryHandle) => {
  const locks = globalThis.navigator?.locks;
  if (!locks) return () => {};

  const directory = root as FileSystemDirectoryHandle & AsyncIterable<[string, FileSystemHandle]>;
  if (typeof directory[Symbol.asyncIterator] === 'function') {
    await locks.request(archiveLock, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      for await (const [name, handle] of directory) {
        if (handle.kind === 'file' && temporaryName.test(name)) {
          await root.removeEntry(name).catch(() => undefined);
        }
      }
    });
  }

  let unlock = () => {};
  const lifetime = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  await new Promise<void>((resolve, reject) => {
    void locks
      .request(archiveLock, { mode: 'shared' }, async () => {
        resolve();
        await lifetime;
      })
      .catch(reject);
  });
  return unlock;
};

const createTemporaryArchive = async () => {
  const storage = globalThis.navigator?.storage;
  if (typeof storage?.getDirectory !== 'function') return undefined;

  let release: (() => Promise<void>) | undefined;
  try {
    const root = await storage.getDirectory();
    const unlock = await leaseArchiveStorage(root);
    const name = `readest-nas-${crypto.randomUUID()}.zip`;
    release = async () => {
      try {
        await root.removeEntry(name);
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
      } finally {
        unlock();
      }
    };
    const handle = await root.getFileHandle(name, { create: true });
    if (typeof handle.createWritable === 'function') {
      return { handle, writable: await handle.createWritable(), release };
    }
  } catch (error) {
    await release?.().catch(() => {});
    if (
      !(error instanceof DOMException) ||
      (error.name !== 'NotSupportedError' && error.name !== 'SecurityError')
    ) {
      throw error;
    }
    return undefined;
  }
  await release?.();
  return undefined;
};

const assertFullResponse = (response: Response) => {
  if (response.status === 401 || response.status === 403) {
    throw new Error(UploadFileError.Unauthorized);
  }
  if (response.status !== 200 || response.headers.has('Content-Range')) {
    throw new Error(UploadFileError.DownloadFailed);
  }
};

const writeResponse = async (
  response: Response,
  writable: FileSystemWritableFileStream,
  start: number,
  total: number | undefined,
  onProgress?: ProgressHandler,
) => {
  if (!response.body) throw new Error(UploadFileError.DownloadFailed);

  let received = start;
  const reader = response.body.getReader();
  const startedAt = performance.now();
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
      try {
        chunk = await reader.read();
      } catch (cause) {
        return { received, interruption: new Error('Archive download was interrupted', { cause }) };
      }
      if (chunk.done) break;
      const next = received + chunk.value.byteLength;
      if (total !== undefined && next > total) throw new Error('Invalid archive download size');
      await writable.write(chunk.value);
      received = next;
      onProgress?.({
        progress: received,
        total: total ?? 0,
        transferSpeed: ((received - start) * 1000) / Math.max(1, performance.now() - startedAt),
      });
    }
  } finally {
    reader.releaseLock();
  }
  const interruption =
    total !== undefined && received !== total
      ? new Error('Incomplete archive download')
      : undefined;
  return { received, interruption };
};

export const downloadNasArchive = async (
  url: string,
  onProgress?: ProgressHandler,
  headers?: Record<string, string>,
  options?: Pick<RequestInit, 'signal' | 'priority' | 'redirect'>,
): Promise<{ file: File; release: () => Promise<void> }> => {
  const filename = getURLFilename(new URL(url, globalThis.location?.href).href);
  const archive = await createTemporaryArchive();
  if (!archive) {
    const { blob, headers: rawResponseHeaders } = await webDownload(
      url,
      onProgress,
      headers,
      options,
    );
    const responseHeaders = new Headers(rawResponseHeaders);
    const total = getBodyLength(responseHeaders);
    if (responseHeaders.has('Content-Range') || (total !== undefined && blob.size !== total)) {
      throw new Error('Incomplete archive download');
    }
    return {
      file: new File([blob], filename, { type: 'application/zip' }),
      release: async () => {},
    };
  }

  const { handle, writable, release } = archive;
  const request = new AbortController();
  const { signal } = request;
  const callerSignal = options?.signal;
  const abort = () => request.abort();
  try {
    if (callerSignal?.aborted) abort();
    callerSignal?.addEventListener('abort', abort, { once: true });
    const initial = await fetch(url, { ...options, signal, headers });
    assertFullResponse(initial);
    const total = getBodyLength(initial.headers);
    const { received, interruption } = await writeResponse(initial, writable, 0, total, onProgress);

    if (interruption) {
      const validator = getRangeValidator(initial.headers);
      if (total === undefined || received >= total || !validator) throw interruption;

      const rangeHeaders = new Headers(headers);
      rangeHeaders.set('Range', `bytes=${received}-`);
      rangeHeaders.set('If-Range', validator.value);
      const resumed = await fetch(url, {
        ...options,
        cache: 'no-store',
        signal,
        headers: rangeHeaders,
      });
      let rest;
      if (resumed.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(
          resumed.headers.get('Content-Range') ?? '',
        );
        const length = getBodyLength(resumed.headers);
        if (
          !range ||
          Number(range[1]) !== received ||
          Number(range[2]) !== total - 1 ||
          Number(range[3]) !== total ||
          resumed.headers.get(validator.header) !== validator.value ||
          resumed.url !== initial.url ||
          !isIdentityEncoded(resumed.headers) ||
          resumed.headers.get('Content-Type')?.toLowerCase().startsWith('multipart/byteranges') ||
          (length !== undefined && length !== total - received)
        ) {
          throw new Error('Invalid archive download range');
        }
        rest = await writeResponse(resumed, writable, received, total, onProgress);
      } else {
        assertFullResponse(resumed);
        await writable.truncate(0);
        await writable.seek(0);
        rest = await writeResponse(
          resumed,
          writable,
          0,
          getBodyLength(resumed.headers),
          onProgress,
        );
      }
      if (rest.interruption) throw rest.interruption;
    }

    if (signal.aborted) throw new DOMException('The download was aborted', 'AbortError');
    await writable.close();
    const file = await handle.getFile();
    return { file: new File([file], filename, { type: 'application/zip' }), release };
  } catch (error) {
    request.abort();
    await writable.abort().catch(() => {});
    await release().catch(() => {});
    throw error;
  } finally {
    callerSignal?.removeEventListener('abort', abort);
  }
};
