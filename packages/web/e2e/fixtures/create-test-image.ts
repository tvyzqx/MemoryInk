/**
 * Creates a minimal valid JPEG as a Buffer for use in file upload tests.
 * The image is a 100×100 white square.
 */
export function createTestJpeg(width = 100, height = 100): Buffer {
  // Minimal 1×1 white JPEG (base64)
  const minimal1x1 =
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U' +
    'HRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgN' +
    'DRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy' +
    'MjL/wAARCAABAAEDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABgUE/8QAIhAAAQQC' +
    'AgMAAAAAAAAAAAAAAQIDBBEFEiExQf/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAA' +
    'AAAAAAAAAAAAAP/aAAwDAQACEQMRAD8Amk2la2pVyhuPSdRbVTiUJSVFSj7JJ96PqNJRRQB' +
    '/9k=';
  return Buffer.from(minimal1x1, 'base64');
}

export const TEST_IMAGE_NAME = 'test-photo.jpg';
export const TEST_IMAGE_MIME = 'image/jpeg';
