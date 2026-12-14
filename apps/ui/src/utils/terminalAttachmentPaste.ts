type UploadedAttachment = { path: string; mime?: string; name?: string };

/** Preserve image boundaries through the relay. The host paces these writes:
 * Windows Codex reads console key records and merges adjacent paste bursts,
 * even when each path has its own bracketed paste frame. */
export function terminalAttachmentPaste(
  items: readonly UploadedAttachment[],
  bracketedPaste: boolean,
): string[] {
  const chunks = items.map((item) => {
    if (/[\x00-\x1f\x7f]/.test(item.path))
      throw new Error('Attachment path contains control characters.');
    const path = item.path.startsWith('/') && /[\s"'`$&|;<>()\\]/.test(item.path)
      ? `'${item.path.replace(/'/g, "'\\''")}'`
      : /\s/.test(item.path) ? `"${item.path.replaceAll('"', '\\"')}"` : item.path;
    const image =
      item.mime?.startsWith('image/') ||
      /\.(png|jpe?g|gif|webp|bmp|tiff?|avif|heic|heif)$/i.test(item.path);
    return { image, text: image || bracketedPaste ? `\x1b[200~${path}\x1b[201~` : path };
  });
  // Space is its own write, after the final image has been classified.
  return chunks.flatMap((chunk, index) => [
    chunk.text,
    ...(index === chunks.length - 1 || !chunk.image || !chunks[index + 1].image ? [' '] : []),
  ]);
}
