import FileChip from './FileChip';
import ImageTiles from './ImageTiles';
import type { MediaBlock } from './transcriptTypes';

const isPicture = (block: MediaBlock) => block.mediaType.startsWith('image/') && block.state !== 'unsupported';

/** The pictures and files of one place in a conversation: the pictures as thumbnails, the rest as chips. */
export default function MediaBlocks({ blocks, imageKeys, imageAliases, role = 'other', dataTranscriptEntry, dataTranscriptBlockIndex }: { blocks: MediaBlock[]; imageKeys?: readonly string[]; imageAliases?: readonly (string | undefined)[]; role?: 'pending' | 'recorded' | 'other'; dataTranscriptEntry?: string; dataTranscriptBlockIndex?: number }) {
  const images = blocks.filter(isPicture);
  const files = blocks.filter((block) => !isPicture(block));
  const keys = imageKeys ?? images.map((image, i) => `${image.mediaId}:${i}`);
  return (
    <div className="media-blocks" data-transcript-entry={dataTranscriptEntry} data-transcript-block-index={dataTranscriptBlockIndex}>
      {images.length > 0 && <ImageTiles images={images} imageKeys={keys} imageAliases={imageAliases} role={role} />}
      {files.map((file, i) => <FileChip key={`${file.mediaId}-${i}`} file={file} />)}
    </div>
  );
}
