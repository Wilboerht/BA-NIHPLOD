import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeImageDimensions,
  ImageValidationError,
  readImageDimensions,
} from '../lib/image.ts';

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  buffer.writeUInt32BE(0x89504e47, 0);
  buffer.writeUInt32BE(0x0d0a1a0a, 4);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function jpeg(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03,
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x00,
    0x03, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

test('readImageDimensions reads PNG and JPEG headers', () => {
  assert.deepEqual(readImageDimensions(png(640, 480), 'image/png'), { width: 640, height: 480 });
  assert.deepEqual(readImageDimensions(jpeg(320, 200), 'image/jpeg'), { width: 320, height: 200 });
});

test('assertSafeImageDimensions rejects excessive pixels and malformed headers', () => {
  assert.throws(
    () => assertSafeImageDimensions(png(10_000, 10_000), 'image/png'),
    ImageValidationError
  );
  assert.throws(
    () => assertSafeImageDimensions(Buffer.from('not-an-image'), 'image/png'),
    ImageValidationError
  );
  assert.deepEqual(assertSafeImageDimensions(jpeg(320, 200), 'image/jpeg'), {
    width: 320,
    height: 200,
  });
});
